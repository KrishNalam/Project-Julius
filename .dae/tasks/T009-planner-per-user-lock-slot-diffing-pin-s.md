---
id: T009
title: Planner: per-user lock, slot diffing, pin/skip slot routes
state: merged
deps: T007
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test
delegate: 88d27759
---

## Goal
Stop the planner from wiping and re-pushing every prep slot (and racing itself into duplicates) on each change, now
that every direct edit triggers a replan; and let the user move (pin) or delete (skip) a prep slot.

## Acceptance (done = all true)
- [ ] `test:` passes, no network, no `.env`; existing `tests/scheduler.test.js` passes unchanged
- [ ] `withUserLock`, diffing `replan` return shape, pinned/skipped semantics, and slot routes exactly per ARCH "Planner churn fix" + routes table
- [ ] PrepSlot gets `pinned`, `skipped` per ARCH "Data model"
- [ ] `tests/planner.test.js` (`describe('planner')`) with `mockGoogle()` + connected user:
  - two concurrent `GET /api/planner` (`Promise.all`) on a flagged task → PrepSlot count equals one plan (no duplicates)
  - second `GET /api/planner` with nothing changed → zero new google calls
  - changing one task's difficulty → only that task's slots are deleted/inserted on Google; another task's slots keep their `_id` and `gcalEventId` with no calls for them
  - `PATCH /api/planner/slots/:id` new time → 200, `pinned:true`, `events.patch` with its eventId, slot survives a following replan at the new time; item's total planned minutes unchanged
  - invalid body (`startTime:'25:00'`, start ≥ end) → 400; other user's slot → 404
  - `DELETE /api/planner/slots/:id` → `events.delete`, slot absent from `GET /api/planner`, a replacement block is placed at a different date/time
  - completing the task removes its pinned and skipped slots

## Context
- Files touched: `backend/services/scheduler.js`, `backend/routes/planner.js`, `backend/models/PrepSlot.js`, `backend/tests/planner.test.js` (new)
- Do not edit `tests/scheduler.test.js` (it calls `replan(userId)` directly and reads `{slots, warnings}` — keep both working).
- Use `gcal.pushItem(user, slot, 'slot')` / `gcal.removeItem(user, id)` (T007); don't edit `googleCalendar.js`.
- Interfaces: ARCH "Planner churn fix (backlog H, T009)", routes table rows for `/api/planner*`.

## Log

- 11-29 20:14 merged by queue, tests green