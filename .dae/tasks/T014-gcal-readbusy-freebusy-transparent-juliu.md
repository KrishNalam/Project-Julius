---
id: T014
title: gcal.readBusy (freebusy) + transparent Julius events + busy status in settings + gcalMock freebusy
state: merged
deps: 
milestone: 3
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern="gcal|settings"
delegate: 69f98ad9
---

## Goal
AC2 plumbing: read the user's busy times from Google (freebusy.query on primary + target calendar), make Julius's own
events transparent so they never count as busy, expose busy-read status in settings, and extend the googleapis mock.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes, and the full `npm test` stays green
- [ ] `tests/gcalMock.js`: `g.busy`, `g.busyErrors`, `g.addBusy(dateKey, start, end, calendarId='primary')`,
      `api.freebusy.query` exactly as ARCH "AC2 → tests/gcalMock.js additions" (recorded in `g.calls`, `failNext` works)
- [ ] `gcal.readBusy(user, fromKey, toKey)` and `gcal.busyStatus(user)` exactly as ARCH "AC2"; exported
- [ ] `toGcalEvent` and `toGcalSlotEvent` bodies include `transparency: 'transparent'`
- [ ] `GET /api/settings` `.google.busy` = `busyStatus(user)` (`{ on, lastReadAt, error }`)
- [ ] `ponytail:` comments: all-day busy dropped (vacations ignored); in-memory status resets on restart
- [ ] Tests (gcal.test.js): unconnected → null and no calls; requestBody items = primary + cal_julius (deduped when
      calendarId is 'primary'); timed block → `[startMin, endMin]` on its local date; block spanning midnight split
      across two dates; all-day block dropped; per-calendar error → other calendar still used + error string;
      freebusy failure → `{ busyByDate: {}, error }` and no throw; busyStatus reflects last read; inserted task + slot
      bodies carry `transparency: 'transparent'`
- [ ] Tests (settings.test.js): update the `deepEqual(res.body.google, …)` at ~line 206 to include `busy`
      (`on: true, lastReadAt: null, error: null` before any read); unconnected → `busy.on === false`

## Context
- Files touched: `backend/tests/gcalMock.js`, `backend/services/googleCalendar.js`, `backend/routes/settings.js`,
  `backend/tests/gcal.test.js`, `backend/tests/settings.test.js`
- Interfaces: ARCH.md "M3 → AC2". Don't call `targetCalendarId` in readBusy (it may create a calendar) — use
  `user.google.calendarId` as stored. Local time everywhere (same convention as dueDate keys).
- T015 depends on this task for `readBusy` + the mock; keep the signatures exact.

## Log

- 11-29 20:42 merged by queue, tests green