---
id: T010
title: Google account + calendar choice routes, calendar move
state: merged
deps: T007
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test
delegate: d155da71
---

## Goal
Let the user pick which Google account (account chooser, email shown) and which calendar Julius writes to, moving
future Julius-owned events when the calendar changes.

## Acceptance (done = all true)
- [ ] `test:` passes, no network, no `.env`
- [ ] Routes `/api/google/{status,auth-url,callback,disconnect,calendars,calendar}` exactly per ARCH routes table; `listCalendars` + `moveToCalendar` per ARCH "services/googleCalendar.js" and "Calendar switch (AC5, T010)"
- [ ] `tests/google.test.js` (`describe('google')`) with `mockGoogle()`:
  - auth-url contains `prompt=select_account%20consent` (or `+`) and `openid`/`email` scopes
  - callback: stub `createOAuthClient().getToken` (mock `OAuth2.prototype.getToken` from googleapis) returning tokens with an unsigned `id_token` built via `jwt.sign({email}, 'x')` → user.google.email set, redirect `?google=connected`; different email than stored → calendarId cleared
  - disconnect keeps email + calendarId, `connected:false`; status reflects it
  - GET calendars → only writer/owner calendars, `selected:'cal_julius'`; not connected → 400; list failing 500 → 502
  - PUT calendar `'primary'` with a future task, a future slot, a past task (all with gcalEventId) → `events.move` for the two future ones only, ids unchanged, `{moved:2, failed:0}`, user.calendarId = 'primary'
  - move failing for one item → `failed:1`, that item has no gcalEventId + `gcalSyncError`, `pendingDeletes` has the old one
  - PUT `'cal_ro'` (reader) or unknown id → 400; PUT `'new'` → `calendars.insert`, then moves
  - a manually-created Google event never appears in any call (only stored ids are used)

## Context
- Files touched: `backend/routes/google.js`, `backend/services/googleCalendar.js` (append `listCalendars`, `moveToCalendar`; don't change T007's functions), `backend/tests/google.test.js` (new)
- `jwt` (jsonwebtoken) is already required in `routes/google.js`; use `jwt.decode`, no new deps.
- Interfaces: ARCH routes table (google rows), "Calendar switch (AC5, T010)".

## Log

- 11-29 20:13 merged by queue, tests green