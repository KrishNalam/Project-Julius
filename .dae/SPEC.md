# SPEC: Julius — personal academic planner

Single user (Krish), runs locally. Backend: Express 5 + Mongoose (backend/), frontend: React + Vite (frontend/).

## What exists today (as-built, Nov 2026)
- JWT auth (register/login), Tasks, Events, Rules (blocked-time, keyword-hours, working-hours, daily-cap).
- Document upload (PDF/DOCX) → text → chrono-node date extraction → events.
- Google Calendar OAuth + sync of tasks/prep slots.
- Prep scheduler (services/scheduler.js): places 60-min prep blocks before due dates, within working hours, under a daily cap, up to 14 days back. Prep amount = task.prepHours (manual) or keyword-hours rule.
- No tests.

## Milestone 1 (done) — tests, Quercus, difficulty-aware prep
- AC1: `npm test` in backend/ runs a node:test suite against an in-memory MongoDB (no network, no real credentials). Exits 0.
- AC2: Quercus sync — with `QUERCUS_TOKEN` and `QUERCUS_BASE_URL` (default https://q.utoronto.ca) in .env, `POST /api/quercus/sync` pulls the user's active courses and their assignments/quizzes (Canvas REST API, paginated via Link headers) and upserts them as Tasks keyed by Canvas id (re-sync never duplicates; changed due dates update). Stores course code, assignment group weight (%) and points.
- AC3: Missing/invalid token → 400/401 JSON error with a clear message; Canvas 5xx or network error → 502, no partial deletes.
- AC4: Difficulty — each Task gets `difficulty` 1–5. Auto-derived for Quercus items from type + weight (exam/midterm/test or weight ≥ 20% → 5; 10–20% → 3–4; quiz/<5% → 1–2), user can override via PATCH /api/tasks/:id. Manual tasks default 3.
- AC5: Prep hours default = f(difficulty) (1→1h, 2→2h, 3→4h, 4→6h, 5→10h) unless prepHours was set manually or a keyword-hours rule matches (rule wins, then manual, then difficulty). Scheduler lookback scales with difficulty (difficulty 5 → starts 14 days out, 1 → 2 days) and spreads blocks rather than cramming them the day before.
- AC6: Frontend shows difficulty on tasks with an override control, and a "Sync Quercus" button with result counts (created/updated/unchanged).

## Non-goals (M1)
Multi-user hardening, deployment, Gmail, LLM features.

## Milestone 2 (done) — Settings UI + direct Google Calendar control
- AC1: Settings page (frontend route/tab) where the user enters and saves: Quercus token + base URL (stored on the User doc, never returned in full — masked like `••••abcd`), and sees Google connection status. `POST /api/quercus/sync` uses the user's saved token, falling back to env QUERCUS_TOKEN.
- AC2: Choose the Google account: "Connect Google" always shows Google's account chooser (`prompt: 'select_account consent'`); "Switch account" disconnects and reconnects. Status shows the connected account email.
- AC3: Choose the target calendar: `GET /api/google/calendars` lists the account's writable calendars (+ option "Create 'Julius' calendar"); `PUT /api/google/calendar {calendarId}` saves it. All pushes go to that calendar.
- AC4: Direct edits: creating, editing (title/date/time) or deleting a task, event, or prep slot in Julius creates/patches/deletes the matching Google event immediately (events.insert / events.patch / events.delete), not only on a full sync. Google errors never lose the Julius-side change: the item is saved and marked `gcalSyncError` with a retry on next sync.
- AC5: Switching calendar moves future Julius-owned events: deletes them from the old calendar and recreates them in the new one (ids updated); events Julius didn't create are never touched.
- AC6: Tests mock googleapis (no network); `npm test` stays green.

## Milestone 3 (done) — Planning v2: plan ahead for everything, realistically
- AC1: Every incomplete Quercus item with a future due date gets prep (difficulty 1 → 1h) — no difficulty threshold. One-time backfill sets needsPrep on existing future, incomplete synced tasks; re-sync keeps a user's explicit "no prep" choice (needsPrepOverridden).
- AC2: Busy-time aware: when Google is connected, the planner reads busy times (freebusy.query on the user's primary + target calendars, excluding Julius-created prep events) for the planning horizon and never places prep over them. Google failure → plan without busy data and surface a warning; never crash.
- AC3: Most-constrained-first: items are placed in order of (fewest available hours in their window ÷ hours needed), so short-window items aren't crowded out by long-window ones; ties by due date then difficulty desc.
- AC4: Overflow: if an item can't fit in its difficulty window, extend the window earlier (up to 21 days, never before today) before giving up; whatever still doesn't fit is reported per day as "overloaded" in GET /api/planner (`overload: [{date, neededHours, availableHours, items:[...]}]`) and shown in the Planner UI.
- AC5: Frontend: Planner shows overload warnings with the affected items and a hint (raise daily cap / working hours); Settings shows busy-time status (on/off, last read).
- AC6: Tests (mocked googleapis freebusy) cover the 10-quizzes-due-same-day case: all get prep, none overlap busy blocks, constrained items placed first.

## Future milestones (record — not built yet)
- M4: Gmail read-only (OAuth, gmail.readonly) → LLM (Claude API, Haiku) extracts events/deadlines from emails → proposed events the user confirms; planner reschedules prep/gym around them.
- M5: "Tell Julius" chat — natural-language facts/preferences ("gym MWF evenings", "MAT137 midterm is hard") stored as rules/overrides via Claude API tool calls.
- M6: Study overview — from syllabus (Quercus files/pages + uploaded docs) and test coverage, LLM produces a per-prep-block "what to study" plan attached to each PrepSlot.
- M7: Habit blocks (gym, meals, sleep) as flexible recurring rules the scheduler places around fixed events.
- Later: background re-planning (cron) when new emails/assignments arrive; push to Google Calendar automatically.

## Constraints
- Secrets only in backend/.env (gitignored). Tests must never call real Canvas/Google/Anthropic — mock fetch.
- Node ≥ 22 (erebus has it at ~/.local/node/bin).

## Backlog from M1 blind review (not in M1)
- GET /api/planner replans on every read + App.jsx double-refresh → duplicate PrepSlots / GCal churn; needs per-user lock + slot diffing (H).
- addRule in App.jsx appends instead of replacing working-hours/daily-cap → ghost rule, 404 on delete (M).
- Document import titles = matched date text ("next Friday") (M).
- Null user with valid JWT → 500; malformed dueDate → NaN keys (L).
- T006 nit: TaskList shows courseCode next to a title already prefixed '<courseCode>: ' by sync → course shown twice (fix in M2 or QA follow-up)
- T004: concurrent syncs → unique-index 500 (L); `courses` count misses courses with zero assignments (L)
- PATCH /api/tasks/:id accepts empty title server-side (L, from T012)
- Planner.jsx:104 skip error opens edit form with stale draft (L, T012 nit)
- Sass deprecations (@import, darken/lighten) will break on Dart Sass 3 (L)
- Overload header shows only unfit items ("needs 4h, only 0h fit") though 6h for that due date were placed — show total demand vs placed for the date (L/UX, M3 QA)
