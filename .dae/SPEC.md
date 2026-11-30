# SPEC: Julius — personal academic planner

Single user (Krish), runs locally. Backend: Express 5 + Mongoose (backend/), frontend: React + Vite (frontend/).

## What exists today (as-built, Nov 2026)
- JWT auth (register/login), Tasks, Events, Rules (blocked-time, keyword-hours, working-hours, daily-cap).
- Document upload (PDF/DOCX) → text → chrono-node date extraction → events.
- Google Calendar OAuth + sync of tasks/prep slots.
- Prep scheduler (services/scheduler.js): places 60-min prep blocks before due dates, within working hours, under a daily cap, up to 14 days back. Prep amount = task.prepHours (manual) or keyword-hours rule.
- No tests.

## Milestone 1 (this build) — tests, Quercus, difficulty-aware prep
- AC1: `npm test` in backend/ runs a node:test suite against an in-memory MongoDB (no network, no real credentials). Exits 0.
- AC2: Quercus sync — with `QUERCUS_TOKEN` and `QUERCUS_BASE_URL` (default https://q.utoronto.ca) in .env, `POST /api/quercus/sync` pulls the user's active courses and their assignments/quizzes (Canvas REST API, paginated via Link headers) and upserts them as Tasks keyed by Canvas id (re-sync never duplicates; changed due dates update). Stores course code, assignment group weight (%) and points.
- AC3: Missing/invalid token → 400/401 JSON error with a clear message; Canvas 5xx or network error → 502, no partial deletes.
- AC4: Difficulty — each Task gets `difficulty` 1–5. Auto-derived for Quercus items from type + weight (exam/midterm/test or weight ≥ 20% → 5; 10–20% → 3–4; quiz/<5% → 1–2), user can override via PATCH /api/tasks/:id. Manual tasks default 3.
- AC5: Prep hours default = f(difficulty) (1→1h, 2→2h, 3→4h, 4→6h, 5→10h) unless prepHours was set manually or a keyword-hours rule matches (rule wins, then manual, then difficulty). Scheduler lookback scales with difficulty (difficulty 5 → starts 14 days out, 1 → 2 days) and spreads blocks rather than cramming them the day before.
- AC6: Frontend shows difficulty on tasks with an override control, and a "Sync Quercus" button with result counts (created/updated/unchanged).

## Non-goals (M1)
Multi-user hardening, deployment, Gmail, LLM features.

## Future milestones (record — not built yet)
- M2: Gmail read-only (OAuth, gmail.readonly) → LLM (Claude API, Haiku) extracts events/deadlines from emails → proposed events the user confirms; planner reschedules prep/gym around them.
- M3: "Tell Julius" chat — natural-language facts/preferences ("gym MWF evenings", "MAT137 midterm is hard") stored as rules/overrides via Claude API tool calls.
- M4: Study overview — from syllabus (Quercus files/pages + uploaded docs) and test coverage, LLM produces a per-prep-block "what to study" plan attached to each PrepSlot.
- M5: Habit blocks (gym, meals, sleep) as flexible recurring rules the scheduler places around fixed events.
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
