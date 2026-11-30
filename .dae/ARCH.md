# ARCH — julius

> Written by the Architect. Approved by you before workers start (gate #2).

## Overview
As built: Express 5 + Mongoose API (`backend/`, CommonJS) and React 19 + Vite SPA (`frontend/`, ESM) that calls
`/api/*` via `src/api.js` (`apiFetch(path, {method, body})`, Bearer JWT from localStorage). Every mutating route
ends with `replanAndSync(user)` (`services/scheduler.js`), which rebuilds all PrepSlots from Rules + flagged
Tasks/Events and mirrors them to Google Calendar via `gcal.trySync` (a no-op unless the user connected Google
and `GOOGLE_CLIENT_*` is set — so tests never touch Google). `server.js` currently builds the app *and* connects
to Mongo/listens on import, so nothing is testable.

M1 adds:
```
            POST /api/quercus/sync
 frontend ──────────────────────────▶ routes/quercus.js ──▶ services/quercus.js ──fetch──▶ Canvas REST
    │  PATCH /api/tasks/:id {difficulty}        │  upsert Tasks (keyed by quercus.assignmentId)
    └────────────────────────────────▶ routes/tasks.js        │
                                                │             ▼
                     services/difficulty.js ◀───┴──── services/scheduler.js (prep = rule > manual > difficulty)
```

## Modules & interfaces
| Module | Owns | Interface |
|---|---|---|
| `backend/app.js` (new, T001) | Express app: middleware, all routers, error handler. No DB connect, no listen. | `module.exports = app`. Mounts `app.use('/api/quercus', auth, require('./routes/quercus'))`. |
| `backend/server.js` (T001) | `require('dotenv').config()`, JWT_SECRET check, `mongoose.connect`, `app.listen`. | unchanged CLI: `npm start` |
| `backend/tests/helpers.js` (T001) | In-memory Mongo + HTTP client for tests. | `async setup() → { request, makeUser, reset, teardown }` — see Test strategy. |
| `backend/services/difficulty.js` (T002) | Pure difficulty math. | `deriveDifficulty({ title, isQuiz, weight }) → 1..5`; `prepHoursFor(difficulty) → 1\|2\|4\|6\|10`; `lookbackDaysFor(difficulty) → 2\|5\|8\|11\|14` |
| `backend/models/Task.js` (T002) | Task schema (see Data model). | — |
| `backend/routes/tasks.js` (T002) | Task CRUD. | POST accepts optional `difficulty` (int 1–5, default 3) and optional `prepHours` (omitted/null = auto). PATCH allows `difficulty` (sets `difficultyOverridden=true`) and `prepHours` (`null` clears back to auto). Invalid difficulty → 400 `{error}`. |
| `backend/services/quercus.js` (T003) | Canvas HTTP client. Reads nothing from env. | `class QuercusError extends Error { status }` (status = HTTP code the route should return). `async canvasGetAll(path, { baseUrl, token }) → array` (follows `Link: <url>; rel="next"`). `async fetchQuercusItems({ baseUrl, token }) → Item[]`. Uses `globalThis.fetch` at call time (so `mock.method(globalThis,'fetch',…)` works). |
| `backend/routes/quercus.js` (T001 stub → T004) | Sync endpoint. | `POST /api/quercus/sync` → 200 `{ courses, created, updated, unchanged }`. Errors: `{ error }` with 400 / 401 / 502. |
| `backend/services/scheduler.js` (T005) | Prep planning. | `replan(userId)` / `replanAndSync(user)` unchanged signatures. Additionally exports `prepMinutesFor(item, config)`, `buildConfig(rules)`. |
| `frontend` (T006) | UI. | Consumes the routes above only. |

### Canvas (Quercus) contract — T003
- Auth header `Authorization: Bearer <token>`; base default `https://q.utoronto.ca`; all paths under `/api/v1`.
- Courses: `GET /api/v1/courses?enrollment_state=active&per_page=100` → use `id`, `course_code`, `apply_assignment_group_weights`.
- Per course: `GET /api/v1/courses/:id/assignment_groups?include[]=assignments&per_page=100` → group `group_weight`,
  `assignments[]` with `id, name, due_at (ISO UTC|null), points_possible, is_quiz_assignment, submission_types, html_url, published`.
  Skip unpublished assignments. Classic quizzes appear here as assignments (`is_quiz_assignment` or `submission_types` includes `online_quiz`).
- Pagination: follow `rel="next"` URL from the `Link` header verbatim until absent.
- Error mapping (thrown as `QuercusError`): Canvas 401 → status 401 "Quercus token is invalid or expired — generate a new one in Quercus → Account → Settings"; other 4xx → 502 with Canvas status in message; 5xx → 502; fetch rejects (network) → 502 "Could not reach Quercus".
- `Item` (normalized):
  ```
  { assignmentId: String, courseId: String, courseCode: String, title: String,
    dueDate: 'YYYY-MM-DD' | '',          // local date of due_at
    points: Number|null, isQuiz: Boolean, url: String,
    groupWeight: Number|null,            // null when course doesn't apply group weights
    weight: Number|null }                // effective % of course grade:
                                         // groupWeight * points / sum(points of published assignments in group); null if unknowable
  ```

### Sync semantics — T004
1. No `QUERCUS_TOKEN` in env → 400 `{error: "QUERCUS_TOKEN is not set in backend/.env"}`. Base = `QUERCUS_BASE_URL || 'https://q.utoronto.ca'`. Env is read per request.
2. Fetch **everything** first (`fetchQuercusItems`); any `QuercusError` → `res.status(err.status).json({error})` with zero DB writes. Never delete Tasks.
3. For each item, find Task by `{ userId, 'quercus.assignmentId' }`:
   - missing → create `{ title: "<courseCode>: <title>", dueDate, source:'quercus', quercus:{…}, difficulty: deriveDifficulty(item), needsPrep: difficulty >= 3 && !!dueDate }` → `created++`.
   - present → if any of title/dueDate/points/weight/groupWeight differ, update them (+ difficulty if `!difficultyOverridden`) → `updated++`, else `unchanged++`. Never touch `completed`, `needsPrep`, `prepHours`, overridden difficulty.
4. `await replanAndSync(user)`; respond `{ courses: <number of courses>, created, updated, unchanged }`.

### Difficulty rules — T002 (first match wins)
1. title matches `/\b(exam|midterm|test|final)\b/i` or `weight >= 20` → 5
2. `weight >= 15` → 4
3. `weight >= 10` → 3
4. `weight >= 5` → 2
5. `weight != null` (i.e. < 5) → 1
6. weight unknown: `isQuiz` → 1, else 3

`prepHoursFor`: {1:1, 2:2, 3:4, 4:6, 5:10}. `lookbackDaysFor`: {1:2, 2:5, 3:8, 4:11, 5:14}.

### Scheduler changes — T005
- `prepMinutesFor(item, config)`: keyword-hours rule match → rule; else `item.prepHours != null` → manual; else `prepHoursFor(item.difficulty ?? 3)`. Events keep their schema default `prepHours: 1` (unchanged behaviour).
- Lookback window: tasks `lookbackDaysFor(task.difficulty ?? 3)`; events keep 14.
- Spread: with `n = ceil(minutes / 60)` blocks and candidate `days` (due−1 backward, never before today), pass 0 tries only the preferred days `days[Math.floor(i * days.length / n)]` for `i = 0..n-1` (deduped); later passes fall back to the existing one-block-per-day-over-all-days loop. Example: difficulty 3 (4h, window 8) due in 20 days, no constraints → slots on due−1, due−3, due−5, due−7.

## Data model
`Task` additions/changes (T002):
```js
prepHours: { type: Number, min: 0.5, max: 40, default: null },   // was default 1; null = auto from difficulty
difficulty: { type: Number, min: 1, max: 5, default: 3, validate: Number.isInteger },
difficultyOverridden: { type: Boolean, default: false },
source: { type: String, enum: ['manual', 'quercus'], default: 'manual' },
quercus: {
  assignmentId: String, courseId: String, courseCode: String,
  points: Number, groupWeight: Number, weight: Number, url: String,
},
// index: { userId: 1, 'quercus.assignmentId': 1 }, unique, partialFilterExpression: { 'quercus.assignmentId': { $type: 'string' } }
```
Existing tasks keep their stored `prepHours: 1` and so count as manual — acceptable for a single user; clear with PATCH `prepHours: null`.
No other model changes in M1.

## Key decisions (with rejected alternatives)
- Split `app.js`/`server.js` so tests import the app without connecting/listening. Rejected: env-flag guard in server.js.
- Tests use stdlib `node:test` + `mongodb-memory-server` (only new devDep); HTTP via `app.listen(0)` + a `fetch` captured before any mock. Rejected: supertest (extra dep), jest (heavier, CJS/ESM friction).
- Canvas mocked with `mock.method(globalThis, 'fetch', impl)`; quercus service calls `globalThis.fetch` at call time. Rejected: DI plumbing through the route.
- One Canvas call per course via `assignment_groups?include[]=assignments` (gets weights + assignments together). Rejected: separate `/assignments` + `/quizzes` calls (more requests, quizzes already appear as assignments).
- Difficulty uses **effective** weight (group weight split by points), not raw group weight — otherwise every item in a "Problem sets 20%" group would be difficulty 5.
- Override tracked by `difficultyOverridden` so re-sync never clobbers the user's choice.
- Quercus tasks auto-flag `needsPrep` when difficulty ≥ 3 (on create only). SPEC is silent; without this, synced items never get prep.

## Test strategy
- Layout: `backend/tests/*.test.js` (dir is `tests/`, not `test/`, so Node's default discovery skips `helpers.js`), run by `npm test` = `node --test` (default discovery; `npm test -- --test-name-pattern=x` filters — flags after a file glob are silently ignored) (in backend/). Each file calls `setup()` in `before`, `teardown()` in `after`, `reset()` in `beforeEach` if needed. Name top-level `describe`s after the area (`quercus`, `difficulty`, `scheduler`, `tasks`) so `--test-name-pattern` selects them.
- `helpers.setup()`: sets `process.env.JWT_SECRET ??= 'test-secret'`, starts `MongoMemoryServer`, `mongoose.connect`, listens `app` on port 0. Returns
  - `request(method, path, { token, body } = {}) → { status, body }` (uses the real fetch captured at module load),
  - `makeUser(email = 'u@test.dev') → { user, token }` (creates User with dummy passwordHash, signs JWT `{ userId }`),
  - `reset()` (deleteMany on every collection), `teardown()` (close server, disconnect, stop mongod).
- No secrets, no network at test time. `mongodb-memory-server` downloads a mongod binary once at `npm ci`; it's cached under `~/.cache/mongodb-binaries`.
- Full suite (`test_cmd`): `cd backend && npm ci && npm test && cd ../frontend && npm ci && npm run build`

## Milestones
1. M1 (detailed into tasks): tests, Quercus sync, difficulty-aware prep — T001–T006.
2. M2: Gmail read-only → Claude Haiku extracts deadlines → user-confirmed proposed events; replan around them.
3. M3: "Tell Julius" chat → NL facts/preferences stored as rules/overrides via Claude tool calls.
4. M4: Study overview — syllabus + coverage → per-PrepSlot "what to study" plan.
5. M5: Habit blocks (gym/meals/sleep) as flexible recurring rules placed around fixed events.

## Risks
- `mongodb-memory-server` needs a one-time mongod download (network at install, not at test). If erebus can't fetch it, set `MONGOMS_SYSTEM_BINARY` to a local mongod.
- Canvas `group_weight` is meaningless when `apply_assignment_group_weights` is false → weight null → difficulty falls back to keyword/quiz/3.
- Timezone: `due_at` 23:59 UTC-ish edge cases convert to local date on the machine running the backend; fine for single local user.
- Scheduler tests depend on "today"; write them with due dates relative to `new Date()` far enough out (≥ 20 days) that the window is never clipped.
