# Notes for AI coding agents

You are probably helping someone set up their own copy of Pocket Coach. This file is the short version of the README for you. Read the README for details.

## First-time setup checklist

Work through these in order. Ask the person before anything that costs money, creates cloud resources, or needs a password.

1. **Install and test.** Run `npm install` and then `npm test`. All tests should pass with no cloud access.
2. **Exercise animations (the app looks empty without them).**
   - The GIFs are not in this repo. The app shows a grey placeholder until `public/gifs/<slug>.gif` exists.
   - To download the default set, tell the person in one or two sentences where it comes from and whose terms apply:
     - It comes from [hasaneyldrm/exercises-dataset](https://github.com/hasaneyldrm/exercises-dataset).
     - The media is © Gym visual (https://gymvisual.com/). It is outside this project's MIT license and the dataset's MIT license.
     - Gym visual's terms apply: https://gymvisual.com/content/3-terms-and-conditions-of-use.
   - If they agree, run `./scripts/sync-gifs.sh`. It needs `git` and network access, and copies 28 GIFs (180×180) into `public/gifs/`.
   - Leave those files untracked. `.gitignore` already excludes `public/gifs/*.gif`, and they must never be committed or pushed to a public repo.
   - If the person declines, the app still works. They can add their own GIFs at the same paths or upload one per exercise in the app.
3. **Personal profile.**
   - Ask the person for these values:
     - which language the app should start in: English (`"en"`, the default) or Turkish (`"tr"`); it can be switched later with the EN/TR button in the header;
     - height, starting weight and goal;
     - daily calorie, protein, water and step targets;
     - diet rules, foods to avoid, and a few go-to meals;
     - anything the coach should know (injuries, schedule, equipment).
   - Write them to `data/profile.json`. That file is gitignored. The shape is in `shared/profile.js` (`DEFAULT_PROFILE`).
   - Only override what they give you; everything else falls back to the defaults.
   - Never put personal data in tracked files.
4. **Run locally.**
   - Run `npm run dev`. The AI coach needs `gcloud auth application-default login` and `GCP_PROJECT_ID` set to a project with Vertex AI enabled. Everything else works without it.
   - The app is unlocked unless `APP_PIN` is set.
5. **Deploy (only if they want it online).**
   - Copy `deploy.env.example` to `.deploy.env` (gitignored) and fill in their project and names.
   - Have the person choose the app password and run the first deploy themselves, so the password never passes through you: `APP_PIN=... ./deploy-gcp.sh`.
   - Upload the profile with `PROFILE_FILE=data/profile.json`.
   - Later deploys need no password.
   - The script keeps usage inside the Google Cloud free tier: 1 instance, image and source-archive cleanup, and 2 secret versions.

## Rules for changes

- **Language.** The UI is English and Turkish: every visible string lives in `src/i18n/en.js` and `src/i18n/tr.js` (a test keeps their keys in sync), built-in exercise text in `shared/i18n/exercises.en.js`, server text in `server/i18n.js`. The AI-coach prompts stay Turkish; in English mode one line asks the coach to answer in English. Code, comments, docs and commit messages are English.
- **Secrets.** No secrets anywhere in the repo. The app password and the profile live in Secret Manager. Vertex AI uses the Cloud Run service account, so there are no API keys.
- **Verification.** Run `npm test` and `npm run build` before you say a change is done.
- **Production data.** The production database is a single SQLite file mirrored to GCS. Download a copy first and never test against it directly.
