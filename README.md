<p align="center">
  <img src="docs/screenshots/hero.png" alt="Pocket Coach on three phones: today's plan, a guided set and the rest timer" width="100%">
</p>

<h1 align="center">Pocket Coach</h1>

<p align="center">
  <b>A phone-first gym companion that you can follow with the phone in your pocket.</b><br>
  Guided sets, spoken countdowns, a rest timer that tells you what's next, and an AI coach that rewrites the plan from what you actually lifted.
</p>

<p align="center">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-20232a?logo=react&logoColor=61dafb">
  <img alt="Node 24" src="https://img.shields.io/badge/Node-24-1f3f1f?logo=node.js&logoColor=8cc84b">
  <img alt="Tailwind 4" src="https://img.shields.io/badge/Tailwind-4-0b1120?logo=tailwindcss&logoColor=38bdf8">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-node%3Asqlite-0f2d3d?logo=sqlite&logoColor=white">
  <img alt="Cloud Run" src="https://img.shields.io/badge/Google%20Cloud%20Run-free%20tier-1a2b4c?logo=googlecloud&logoColor=white">
  <img alt="Gemini on Vertex AI" src="https://img.shields.io/badge/Gemini-Vertex%20AI-2b1b4c?logo=googlegemini&logoColor=white">
</p>

> The interface is available in English and Turkish (switch with the EN/TR button in the header); code, docs and commit history are in English.
> Screenshots use generated demo data.
> Setting it up with an AI coding agent? Point it at [`AGENTS.md`](AGENTS.md).

---

## Why

Most workout apps are built for browsing, not for the moment you are under a barbell. Pocket Coach is built around that moment:
one big button, the weight and reps already filled in, and audio cues so you never have to look at the screen between sets.
It is a single-user PWA that runs as one small container on the Google Cloud free tier.

## A workout, start to finish

| Today | Guided set | Rest | Warm-up |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/today-dark.png" width="200" alt="Today card with progress and a resume button"> | <img src="docs/screenshots/focus.png" width="200" alt="Guided set with weight and rep steppers"> | <img src="docs/screenshots/rest.png" width="200" alt="Rest ring with the next exercise"> | <img src="docs/screenshots/warmup.png" width="200" alt="Guided warm-up stretch with a countdown"> |
| What's on, how long it takes, where you left off. | Big steppers, last session's numbers, left/right tracking for unilateral moves. | Countdown ring, ±15 s, and a preview of the next set. | Every warm-up move gets the same guided screen and timer. |

- **Focus mode.** A full-screen flow that walks through warm-up, every set and a finish summary. Completing a set starts the rest timer and moves you on; a changed weight carries forward to the remaining sets.
- **Hands-free audio.** "Get ready", 3-2-1, "go", a countdown and a gong for timed holds; a 10-second warning and "next: set 3" during rest.
  - *Voice* mode speaks English or Turkish, following the app language, through the Web Speech API.
  - *Music* mode uses Web Audio tones instead, because on iOS any speech pauses your music app and it does not come back.
- **Stays awake.** Screen Wake Lock, re-requested whenever iOS drops it. If the browser refuses, a 2 KB silent looping video keeps the screen on instead.
- **Resume anywhere.** Reload, lose signal or switch apps; the session picks up at the exact set. Edits made offline are queued and synced later.
- **Light and dark.** System, light or dark theme with a high-contrast "iron & chalk" palette that stays readable in a bright gym.
- **English and Turkish.** One tap in the header switches the whole app: screens, exercise cues, spoken cues, coach replies and exports. The setting is stored on the server, so background coach messages use it too. Anything already written (your notes, earlier coach messages) stays in the language it was written in.

| Session overview | AI coach | Nutrition | Light theme |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/session-list.png" width="200" alt="Session list sheet"> | <img src="docs/screenshots/coach.png" width="200" alt="AI coach chat"> | <img src="docs/screenshots/nutrition.png" width="200" alt="Macro and water tracking"> | <img src="docs/screenshots/today-light.png" width="200" alt="Today screen in the light theme"> |

## The AI coach

The coach is a chat on Gemini (Vertex AI) with tools that write to the same database the app uses.

- **Logs for you.** Meals (from text or a photo), sets, body weight, waist, steps and water.
- **Two models, picked automatically.** A fast model handles everyday chat and logging. A planning model is called only when the plan itself has to change.
- **The plan adapts.** After every finished workout the server compares what you lifted with the plan's defaults. It writes the real weights back into the program, and the planner then recalibrates related exercises in other sessions. You get a short coach message explaining what changed, and every change can be undone.
- **Weekly check-in.** Once a week the planner reviews completed sessions, progression and weight/waist trends, and adjusts the coming days.
- **Context-aware.** Tell it you're travelling with only dumbbells and the next days are rebuilt with exercises that fit the equipment.
- **Cost guards.** Per-minute and per-day caps on AI calls, and a daily limit for the planning model.

## Architecture

```text
 Phone (PWA)                       Cloud Run (1 instance, scales to zero)
┌──────────────────────┐  HTTPS   ┌──────────────────────────────────────────┐
│ React 19 + Vite      │ ───────▶ │ Express 5 · node:sqlite                  │
│ Service worker cache │          │  ├─ plan engine (templates, day plans,   │
│ Offline write queue  │          │  │   training context, undoable changes) │
└──────────────────────┘          │  ├─ coach agent ── Vertex AI (Gemini)    │
                                  │  └─ SQLite in /tmp ── snapshot ─▶ GCS    │
                                  └──────────────────────────────────────────┘
```

- **Server.** Express 5 on Node 24 with the built-in `node:sqlite`, so there is no native build step.
- **Storage.**
  - The SQLite file lives in the container's `/tmp`.
  - Every write uploads a snapshot to a versioned GCS bucket before responding.
  - Uploads are conditional on the object generation, so a stale instance can never overwrite newer data.
- **Write safety.**
  - Set, metric and note edits carry client timestamps, and the last writer wins per field.
  - Meals carry a client id, so a replayed request never duplicates them.
- **Auth.** An app password kept in Secret Manager, an HMAC session cookie, and rate-limited login.
- **AI.** Vertex AI authenticates as the Cloud Run service account, so there are no API keys anywhere.
- **Client.** React 19, Tailwind 4 with semantic color tokens, self-hosted Barlow fonts, and lucide icons.

### Project layout

```text
server/        Express app, SQLite access, plan engine, coach agent, post-workout review
shared/        Program data, exercise catalog and the user profile (edit these to make it yours)
src/           React app: workout view, focus mode, coach, nutrition, metrics
src/audio/     Spoken cues, tones and the gong (Web Speech + Web Audio)
src/workout/   Pure workout-flow helpers (resume point, next set, warm-up steps)
tests/         node:test suite (plan engine, coach tools with a mocked Vertex, flow helpers)
public/        Icons, service worker, keep-awake video (exercise GIFs are downloaded separately)
```

## Run it locally

Requires Node 22.5+ (24 recommended).

```bash
npm install
npm run dev                  # API on :8080 + Vite dev server
npm test                     # unit and integration tests
npm run build && npm start   # production build on http://localhost:8080
```

Without `APP_PIN` the app runs unlocked. The AI coach needs Google Cloud credentials with Vertex AI access (`gcloud auth application-default login`) and `GCP_PROJECT_ID` set to that project. Everything else works offline.

### Make it yours

Nothing personal ships with the code. Your body numbers, daily targets, diet rules, meal presets and notes for the coach live in a JSON profile that is merged over neutral defaults (`shared/profile.js`):

```json
{
  "language": "en",
  "heightCm": 178,
  "baselineWeightKg": 82,
  "targets": { "caloriesTarget": 2300, "proteinTarget": 160, "waterTarget": 3.0 },
  "coachNotes": ["Vegetarian; no fish.", "Lunch is at the office canteen."],
  "plannerNotes": "Desk job, tight hip flexors.",
  "excludeFoods": ["fish"],
  "mealPresets": [{ "id": "oats", "name": "Oats + milk", "tag": "Breakfast", "calories": 290, "protein_g": 15, "carbs_g": 40, "fat_g": 8 }]
}
```

- **Language:** `language` (`"en"` or `"tr"`) is the starting language until someone switches it in the app; the default is English.
- **Locally:** save it as `data/profile.json` (gitignored), or point `USER_PROFILE_FILE` at it.
- **On Cloud Run:** run `PROFILE_FILE=path/to/profile.json ./deploy-gcp.sh` once. The profile is stored in Secret Manager and reaches the container as `USER_PROFILE_JSON`.

The training program and exercise catalog live in `shared/programData.js` and `shared/exerciseCatalog.js`. The weekly templates are seeded into SQLite on first run; after that the coach and the plan screen manage them.

### Exercise animations

The exercise GIFs are **not included** in this repository. The app looks for 180×180 animations at `public/gifs/<exercise-slug>.gif` and shows a neutral placeholder when one is missing.

The original setup uses animations from the [hasaneyldrm/exercises-dataset](https://github.com/hasaneyldrm/exercises-dataset) collection. `./scripts/sync-gifs.sh` downloads the 18 the program uses into `public/gifs/`. They stay out of git (`.gitignore`) but are still uploaded on deploy (`.gcloudignore`).

> That media is **© Gym visual — https://gymvisual.com/**. It is not covered by this project's license or by the dataset's MIT license; the dataset redistributes it under a separate permission. Read [Gym visual's terms](https://gymvisual.com/content/3-terms-and-conditions-of-use) and obtain your own license where they require one before using it. You can also drop in your own GIFs, or upload one per exercise from the app.

## Deploy to Cloud Run (free tier)

```bash
cp deploy.env.example .deploy.env   # project id, region, service and app name (gitignored)
APP_PIN='choose-a-password' PROFILE_FILE=data/profile.json ./deploy-gcp.sh   # first deploy
./deploy-gcp.sh                     # every deploy after that
```

`APP_NAME` in `.deploy.env` renames the app (tab title, lock screen, home-screen name) without touching the code.

The script:

- builds from source with Cloud Build;
- deploys with `--max-instances=1`;
- uses a least-privilege runtime service account;
- keeps only the 3 newest container images;
- expires build sources after 3 days.

`APP_PIN` is needed only the first time, or when you want to change the password.

## Credits

- Optional exercise animations: [hasaneyldrm/exercises-dataset](https://github.com/hasaneyldrm/exercises-dataset) (dataset under MIT; media © [Gym visual](https://gymvisual.com/), not included here).
- Fonts: [Barlow and Barlow Condensed](https://github.com/jpt/barlow) via Fontsource (SIL Open Font License).
- Icons: [Lucide](https://lucide.dev) (ISC).

## License

The code is released under the [MIT License](LICENSE). Third-party media referenced above keeps its own terms.
