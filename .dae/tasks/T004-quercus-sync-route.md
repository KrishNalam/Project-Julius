---
id: T004
title: Quercus sync route
state: merged
deps: T002, T003
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern=quercus
---

## Goal
Replace the T001 stub with the real `POST /api/quercus/sync`: read env, fetch via T003's client, upsert Tasks
keyed by Canvas assignment id with derived difficulty, replan, and return counts.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes, no network, no `.env`
- [ ] Behaviour exactly per ARCH "Sync semantics" (400 when `QUERCUS_TOKEN` unset; env read per request; fetch-all-then-write; never deletes)
- [ ] `tests/quercus.test.js` (`describe('quercus')`) with mocked `globalThis.fetch` (set `process.env.QUERCUS_TOKEN` in the test, unset in the 400 case):
  - first sync → created N, Tasks have `source:'quercus'`, courseCode, weight, points, derived difficulty, `needsPrep` per rule
  - second identical sync → `{created:0, updated:0, unchanged:N}`, no duplicate Tasks
  - changed `due_at` → `updated:1`, dueDate changed; user-overridden difficulty and `completed` preserved
  - missing token → 400; Canvas 401 → 401; Canvas 500 on 2nd course → 502 and Task count unchanged from before the call

## Context
- Files touched: `backend/routes/quercus.js` (replace stub), `backend/tests/quercus.test.js` (new)
- Do not edit `app.js` (route is already mounted by T001), `services/quercus.js` (T003), `models/Task.js` / `services/difficulty.js` (T002).
- Call `replanAndSync(user)` from `services/scheduler.js` after writes; `gcal.trySync` is a no-op in tests.
- Interfaces: ARCH "Sync semantics", "Canvas (Quercus) contract", "Data model".

## Log

- Liaison note (from T003): `fetchQuercusItems` result array carries `.skipped = [{courseId, courseCode, status}]` for courses that returned 403/404; include `skipped` in the sync response JSON. 401 → QuercusAuthError, other upstream errors → 502.

- 11-29 19:46 merged by queue, tests green