#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/google-cloud-sdk/bin:$HOME/.local/bin:$PATH"

# Per-install settings live in an untracked file so the script itself stays generic.
# Copy deploy.env.example to .deploy.env (gitignored) and edit it, or export the
# variables before running. DEPLOY_ENV points at another file.
DEPLOY_ENV_FILE="${DEPLOY_ENV:-$(dirname "$0")/.deploy.env}"
if [ -f "${DEPLOY_ENV_FILE}" ]; then
  # shellcheck disable=SC1090
  set -a; . "${DEPLOY_ENV_FILE}"; set +a
fi

PROJECT_ID="${GCP_PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
if [ -z "${PROJECT_ID}" ]; then
  echo "ERROR: set GCP_PROJECT_ID (in .deploy.env or the environment) or run: gcloud config set project <id>"
  exit 1
fi
REGION="${GCP_REGION:-us-central1}"
SERVICE_NAME="${SERVICE_NAME:-pocket-coach}"
APP_NAME="${APP_NAME:-Pocket Coach}"
BUCKET_NAME="${BUCKET_NAME:-${PROJECT_ID}-sqlite-data}"
GCS_OBJECT_NAME="${GCS_OBJECT_NAME:-${SERVICE_NAME}-db.sqlite}"
RUNNER_SA_NAME="${SERVICE_NAME}-runner"
PIN_SECRET="${SERVICE_NAME}-pin"
RUNNER_SA_EMAIL="${RUNNER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
APP_PIN_VALUE="${APP_PIN:-}"

# APP_PIN is only needed to CREATE or CHANGE the password. Normal deploys reuse
# the version already in Secret Manager, so the password never has to be typed.

echo "==> Project: ${PROJECT_ID} | Region: ${REGION} | Service: ${SERVICE_NAME}"

# 1. Create dedicated least-privilege runtime service account (NO Editor role!)
if ! gcloud iam service-accounts describe "${RUNNER_SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "==> Creating least-privilege Service Account ${RUNNER_SA_EMAIL}..."
  gcloud iam service-accounts create "${RUNNER_SA_NAME}" \
    --project="${PROJECT_ID}" \
    --display-name="${APP_NAME} minimal Cloud Run runner"
  sleep 5
fi

# Grant ONLY Vertex AI user role to the dedicated runner SA
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${RUNNER_SA_EMAIL}" \
  --role="roles/aiplatform.user" \
  --quiet >/dev/null

# 2. Ensure GCS bucket exists with enforced public-access-prevention + Object Versioning + 25-version lifecycle cap
if ! gcloud storage buckets describe "gs://${BUCKET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BUCKET_NAME}" \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --uniform-bucket-level-access \
    --public-access-prevention
fi

LIFECYCLE_FILE="$(mktemp)"
cat > "${LIFECYCLE_FILE}" <<'EOF'
{
  "rule": [
    {
      "action": { "type": "Delete" },
      "condition": { "isLive": false, "numNewerVersions": 25 }
    }
  ]
}
EOF
gcloud storage buckets update "gs://${BUCKET_NAME}" \
  --public-access-prevention \
  --versioning \
  --lifecycle-file="${LIFECYCLE_FILE}" >/dev/null
rm -f "${LIFECYCLE_FILE}"

# Grant bucket access ONLY on this single bucket to the dedicated runner SA
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET_NAME}" \
  --member="serviceAccount:${RUNNER_SA_EMAIL}" \
  --role="roles/storage.objectAdmin" \
  --quiet >/dev/null

# 3. Store APP_PIN in GCP Secret Manager (reuse version if unchanged & keep <=2 active versions for Free Tier!)
gcloud services enable secretmanager.googleapis.com --project="${PROJECT_ID}" --quiet
if ! gcloud secrets describe "${PIN_SECRET}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  if [ -z "$APP_PIN_VALUE" ]; then
    echo "ERROR: secret ${PIN_SECRET} does not exist; APP_PIN is required on first setup."
    exit 1
  fi
  printf "%s" "${APP_PIN_VALUE}" | gcloud secrets create "${PIN_SECRET}" \
    --project="${PROJECT_ID}" \
    --replication-policy="automatic" \
    --data-file=- >/dev/null
elif [ -n "$APP_PIN_VALUE" ]; then
  CURRENT_SECRET_VAL="$(gcloud secrets versions access latest --secret="${PIN_SECRET}" --project="${PROJECT_ID}" 2>/dev/null || true)"
  if [ "${CURRENT_SECRET_VAL}" != "${APP_PIN_VALUE}" ]; then
    printf "%s" "${APP_PIN_VALUE}" | gcloud secrets versions add "${PIN_SECRET}" \
      --project="${PROJECT_ID}" \
      --data-file=- >/dev/null
  fi
fi

# Destroy older secret versions beyond the newest 2 so Secret Manager stays strictly in Free Tier (6 free/mo)
OLD_SECRET_VERSIONS="$(gcloud secrets versions list "${PIN_SECRET}" --project="${PROJECT_ID}" --filter="state!=DESTROYED" --sort-by="~createTime" --format="value(name)" | tail -n +3)"
for V in ${OLD_SECRET_VERSIONS}; do
  gcloud secrets versions destroy "${V}" --secret="${PIN_SECRET}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1 || true
done

gcloud secrets add-iam-policy-binding "${PIN_SECRET}" \
  --project="${PROJECT_ID}" \
  --member="serviceAccount:${RUNNER_SA_EMAIL}" \
  --role="roles/secretmanager.secretAccessor" \
  --quiet >/dev/null

# 3b. Optional private user profile (body numbers, targets, diet notes) kept out of the repo.
#     Create or update it with: PROFILE_FILE=path/to/profile.json ./deploy-gcp.sh
PROFILE_SECRET="${SERVICE_NAME}-profile"
if [ -n "${PROFILE_FILE:-}" ]; then
  if gcloud secrets describe "${PROFILE_SECRET}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud secrets versions add "${PROFILE_SECRET}" --project="${PROJECT_ID}" --data-file="${PROFILE_FILE}" >/dev/null
  else
    gcloud secrets create "${PROFILE_SECRET}" --project="${PROJECT_ID}" --replication-policy=automatic --data-file="${PROFILE_FILE}" >/dev/null
  fi
  OLD_PROFILE_VERSIONS="$(gcloud secrets versions list "${PROFILE_SECRET}" --project="${PROJECT_ID}" --filter="state!=DESTROYED" --sort-by="~createTime" --format="value(name)" | tail -n +3)"
  for V in ${OLD_PROFILE_VERSIONS}; do
    gcloud secrets versions destroy "${V}" --secret="${PROFILE_SECRET}" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1 || true
  done
fi
SECRETS="APP_PIN=${PIN_SECRET}:latest"
if gcloud secrets describe "${PROFILE_SECRET}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud secrets add-iam-policy-binding "${PROFILE_SECRET}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${RUNNER_SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" \
    --quiet >/dev/null
  SECRETS="${SECRETS},USER_PROFILE_JSON=${PROFILE_SECRET}:latest"
fi

# 4. Deploy single serverless container using atomic GCS REST sync + /tmp RAM SQLite (zero FUSE bugs!)
gcloud run deploy "${SERVICE_NAME}" \
  --quiet \
  --project "${PROJECT_ID}" \
  --source . \
  --region "${REGION}" \
  --platform managed \
  --execution-environment gen2 \
  --service-account "${RUNNER_SA_EMAIL}" \
  --allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --concurrency 10 \
  --min-instances 0 \
  --max-instances 1 \
  --clear-volumes \
  --clear-volume-mounts \
  --set-env-vars "GCP_PROJECT_ID=${PROJECT_ID},DB_PATH=/tmp/${SERVICE_NAME}-db.sqlite,GCS_BUCKET=${BUCKET_NAME},GCS_OBJECT_NAME=${GCS_OBJECT_NAME},MAX_DAILY_AI_MESSAGES=80,MAX_MINUTE_AI_MESSAGES=8,APP_NAME=${APP_NAME}" \
  --set-secrets "${SECRETS}"

# 5. Artifact Registry free tier is 0.5 GB: keep only the 3 newest images.
#    The repo cleanup policy (infra/artifact-cleanup-policy.json) enforces this
#    in the background (~daily); the prune below applies it right after each deploy.
#    Set KEEP_IMAGES=1 to keep only the image that is serving.
KEEP_IMAGES="${KEEP_IMAGES:-3}"
AR_REPO="cloud-run-source-deploy"
AR_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}"
gcloud artifacts repositories set-cleanup-policies "${AR_REPO}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --policy="$(dirname "$0")/infra/artifact-cleanup-policy.json" \
  --no-dry-run --quiet >/dev/null

OLD_DIGESTS="$(gcloud artifacts docker images list "${AR_IMAGE}" \
  --project="${PROJECT_ID}" --sort-by="~CREATE_TIME" --format="value(version)" \
  | tail -n +$((KEEP_IMAGES + 1)))"
for D in ${OLD_DIGESTS}; do
  gcloud artifacts docker images delete "${AR_IMAGE}@${D}" \
    --project="${PROJECT_ID}" --delete-tags --quiet >/dev/null 2>&1 || true
done
echo "==> Artifact Registry: kept newest ${KEEP_IMAGES} image(s)."

# 6. Source archives uploaded by `gcloud run deploy --source` are only needed during
#    the build; expire them after 3 days so they never pile up in Cloud Storage.
SOURCES_BUCKET="gs://run-sources-${PROJECT_ID}-${REGION}"
if gcloud storage buckets describe "${SOURCES_BUCKET}" >/dev/null 2>&1; then
  gcloud storage buckets update "${SOURCES_BUCKET}" \
    --lifecycle-file="$(dirname "$0")/infra/run-sources-lifecycle.json" >/dev/null
fi
