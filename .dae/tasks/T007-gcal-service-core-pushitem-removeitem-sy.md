---
id: T007
title: gcal service core: pushItem/removeItem/syncAll + sync-error fields + googleapis mock
state: merged
deps: 
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test
delegate: f7e20221
---

## Goal
Replace the best-effort `trySync/upsertItem/upsertSlot/deleteItem/ensureCalendar` helpers with the M2 gcal core
(`pushItem`, `removeItem`, `syncAll`, `targetCalendarId`, `isActive`, `calendarApi`) that records Google failures
on the item (`gcalSyncError`) instead of swallowing them, add all M2 model fields, convert every caller, let
events be edited (title/date), and ship the shared googleapis test stub every other M2 backend task uses.

## Acceptance (done = all true)
- [ ] `test:` passes, no network, no `.env`; all existing tests still pass unchanged
- [ ] `services/googleCalendar.js` exports exactly per ARCH "services/googleCalendar.js" (old helper names gone; `grep -rn "trySync\|upsertItem\|upsertSlot\|deleteItem\|ensureCalendar" backend --include=*.js --exclude-dir=node_modules` is empty)
- [ ] Data model per ARCH "Data model" (all fields except PrepSlot `pinned`/`skipped`, which are T009's)
- [ ] `PATCH /api/events/:id` accepts `title`/`dueDate` per ARCH routes table; pushes to Google when either changed
- [ ] `POST /api/google/sync` returns `{ synced, failed }`; callback calls `gcal.syncAll(user)` directly (it guards itself)
- [ ] `tests/gcalMock.js` exactly per ARCH "Test strategy (M2)"
- [ ] `tests/gcal.test.js` (`describe('gcal')`) with `mockGoogle()`:
  - connected user: POST task with dueDate → one `events.insert` on `cal_julius`, task has `gcalEventId`, `gcalSyncError: null`
  - PATCH task title → `events.patch` with that eventId (no insert); patch failing 404 → insert, new id stored
  - DELETE task → `events.delete` with its id
  - insert failing 500 → POST still 201, task saved with `gcalSyncError` set; then `POST /api/google/sync` → `{synced:≥1, failed:0}` and error cleared
  - delete failing 500 → task gone from DB, `user.google.pendingDeletes` has `{calendarId:'cal_julius', eventId}`; next `/api/google/sync` → `events.delete` retried, list empty
  - PATCH event `{title, dueDate}` → `events.patch`; bad dueDate → 400
  - unconnected user → zero calls recorded

## Context
- Files touched: `backend/services/googleCalendar.js`, `backend/models/{Task,Event,PrepSlot,User}.js`,
  `backend/routes/tasks.js`, `backend/routes/events.js`, `backend/routes/google.js` (only the callback `syncAll` line and `/sync` response),
  `backend/services/scheduler.js` (only the `trySync` block in `replanAndSync` → `removeItem`/`pushItem` loops; T009 rewrites it later),
  `backend/tests/gcalMock.js` (new), `backend/tests/gcal.test.js` (new)
- Do not edit other tests, `routes/planner.js`, `routes/quercus.js`, `app.js`.
- Stub works: `mock.method(require('googleapis').google, 'calendar', () => api)` — the service must call `google.calendar(...)` at call time.
- Interfaces: ARCH "Data model", "services/googleCalendar.js", "Direct edits (AC4)", "Test strategy (M2)".

## Log

- 11-29 20:08 merged by queue, tests green; changed files outside 'Files touched': backend/models/Event.js, backend/models/PrepSlot.js, backend/models/Task.js, backend/models/User.js, backend/routes/events.js, backend/routes/google.js, backend/routes/tasks.js, backend/services/scheduler.js, backend/tests/gcal.test.js, backend/tests/gcalMock.js