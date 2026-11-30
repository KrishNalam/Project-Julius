# ARCH — julius

> Written by the Architect. Approved by you before workers start (gate #2).

## Overview
Express 5 + Mongoose API (`backend/`, CommonJS) and React 19 + Vite SPA (`frontend/`, ESM) calling `/api/*` via
`src/api.js` (`apiFetch(path, {method, body})`). Mutating routes end with `replanAndSync(user)`
(`services/scheduler.js`), which rebuilds PrepSlots and mirrors them to Google Calendar.

## M1 as built (short)
- `app.js` (express app, no listen) / `server.js` (dotenv, mongo, listen). Tests: `backend/tests/*.test.js`, stdlib
  `node:test` + `mongodb-memory-server`; `tests/helpers.js` `setup() → { request, makeUser, reset, teardown }`.
  `npm test -- --test-name-pattern=<area>` filters (top-level `describe` = area name).
- Quercus: `services/quercus.js` (Canvas client, `QuercusError{status}`, `fetchQuercusItems({baseUrl, token})`,
  `.skipped`), `routes/quercus.js` `POST /api/quercus/sync → {courses, created, updated, unchanged, skipped}`.
  Canvas mocked with `mock.method(globalThis, 'fetch', …)`.
- Difficulty: `services/difficulty.js` (`deriveDifficulty`, `prepHoursFor`, `lookbackDaysFor`); Task has
  `difficulty`, `difficultyOverridden`, `source`, `quercus{…}`, `prepHours` (null = auto).
- Scheduler: prep = keyword rule > manual prepHours > difficulty; lookback by difficulty; spread pass 0.

---

## M2 — Settings UI + direct Google Calendar control

```
 Settings tab ──GET/PUT /api/settings*──▶ routes/settings.js ──▶ User.quercus ──▶ routes/quercus.js (token: user > env)
      │──GET/PUT /api/google/calendar(s)──▶ routes/google.js ──▶ gcal.listCalendars / gcal.moveToCalendar
 Task/Event/Slot edits ──▶ routes/{tasks,events,planner}.js ──▶ gcal.pushItem / gcal.removeItem (immediate)
                                         └──▶ scheduler.replanAndSync  (per-user lock + slot diff → only changed slots hit Google)
```

### Data model (T007 unless noted)
```js
// Task, Event, PrepSlot
gcalSyncError: { type: String, default: null },        // last Google error message; null = in sync
// User
quercus: { token: String, baseUrl: String },            // never returned unmasked
google: { …existing, email: String,
          pendingDeletes: [{ calendarId: String, eventId: String, _id: false }] },
// PrepSlot (T009)
pinned:  { type: Boolean, default: false },             // user moved it; replan keeps it as-is
skipped: { type: Boolean, default: false },             // user deleted it; keeps its window busy, hidden from API
```

### `services/googleCalendar.js` (T007; T010 appends listCalendars/moveToCalendar)
Replaces `trySync`, `upsertItem`, `upsertSlot`, `deleteItem`, `ensureCalendar` (all removed; T007 converts every caller).
```js
isConfigured() → bool                         // unchanged
createOAuthClient() → OAuth2                  // unchanged
calendarApi(user) → google.calendar({ version:'v3', auth })   // looks up google.calendar at call time (test stub point)
isActive(user) → bool                         // !!user?.google?.connected && isConfigured()
targetCalendarId(user) → Promise<string>      // user.google.calendarId, else find-by-name/create 'Project Julius', save on user
pushItem(user, doc, kind /* 'task'|'event'|'slot' */) → Promise<boolean>
  // false (no-op) if !isActive(user), or kind !== 'slot' && !doc.dueDate
  // body: task/event = all-day {start:{date}, end:{date: next day}} (existing toGcalEvent); slot = timed (existing toGcalSlotEvent)
  // doc.gcalEventId ? events.patch({calendarId, eventId, requestBody}) : events.insert({calendarId, requestBody})
  // patch 404/410 → insert instead. Success → doc.gcalEventId = data.id (insert), doc.gcalSyncError = null, save, true.
  // Any other error → doc.gcalSyncError = err.message || 'Google Calendar error', save, console.error, false.
  // NEVER throws (wrap the save too).
removeItem(user, gcalEventId) → Promise<void>
  // no-op if !gcalEventId || !isActive(user) || !user.google.calendarId
  // events.delete; 404/410 = fine; other error → user.google.pendingDeletes.push({calendarId, eventId}); save. Never throws.
syncAll(user) → Promise<{ synced, failed }>
  // { synced:0, failed:0 } if !isActive. Retries pendingDeletes (keeps the ones that fail again), then pushItem for
  // every Task with dueDate, every Event, every PrepSlot with skipped !== true. failed = pushItem false count.
// T010:
listCalendars(user) → Promise<[{ id, summary, primary: bool }]>   // calendarList.list({ minAccessRole: 'writer' }).data.items
moveToCalendar(user, newId) → Promise<{ moved, failed }>          // see AC5 below
```
Error status read as `err.response?.status ?? err.status ?? err.code` (gaxios). `CALENDAR_NAME` stays `'Project Julius'`
(the live account already has it; SPEC's "Julius" label is UI text only).

### Routes
| Route | Owner | Contract |
|---|---|---|
| `GET /api/settings` | T008 | 200 `{ quercus: { baseUrl, token: '••••abcd'\|null, tokenSource: 'user'\|'env'\|null }, google: { configured, connected, email: string\|null, calendarId: string\|null } }`. `baseUrl` = saved \|\| env `QUERCUS_BASE_URL` \|\| `https://q.utoronto.ca`. Mask = `'••••' + token.slice(-4)`. |
| `PUT /api/settings/quercus` | T008 | body `{ token?, baseUrl? }`; omitted = unchanged, `''`/`null` = clear; token trimmed; baseUrl must parse with `new URL` and be http/https (else 400 `{error}`), trailing `/` stripped. 200 → same object as GET `.quercus`. |
| `POST /api/quercus/sync` | T008 | token = `user.quercus.token \|\| env QUERCUS_TOKEN`; baseUrl as above. Neither → 400 `{ error: 'No Quercus token — add one in Settings or set QUERCUS_TOKEN in backend/.env' }`. Rest unchanged. |
| `GET /api/google/status` | T010 | `{ configured, connected, email, calendarId }` |
| `GET /api/google/auth-url` | T010 | `prompt: 'select_account consent'`, scopes `calendar` + `openid` + `email`. |
| `GET /api/google/callback` | T010 | email = `jwt.decode(tokens.id_token)?.email` (no extra Google call). If email ≠ stored `google.email` → clear `calendarId` + `pendingDeletes`. Save email, then `syncAll`. |
| `DELETE /api/google/disconnect` | T010 | clears tokens + `connected:false`, **keeps** `email` + `calendarId` (same-account reconnect keeps the chosen calendar). "Switch account" in UI = disconnect → auth-url. |
| `GET /api/google/calendars` | T010 | not connected → 400. 200 `{ calendars: [{id, summary, primary}], selected: calendarId\|null }`. Google error → 502 `{error}`. |
| `PUT /api/google/calendar` | T010 | body `{ calendarId }`; `'new'` → `calendars.insert({summary:'Project Julius'})`; otherwise must be in `listCalendars` → else 400. Same as current → 200 `{calendarId, moved:0, failed:0}`. Else `moveToCalendar`, save, 200 `{ calendarId, moved, failed }`. |
| `POST /api/google/sync` | T007 | 200 `{ synced, failed }` (not connected → 400 as today). |
| `PATCH /api/events/:id` | T007 | now also accepts `title` (non-empty) and `dueDate` (`YYYY-MM-DD`, else 400); pushes to Google when either changes. |
| `GET /api/planner` | T009 | unchanged shape `{slots, warnings}`; slots exclude `skipped`. |
| `PATCH /api/planner/slots/:id` | T009 | body `{ date?, startTime?, endTime? }` (`YYYY-MM-DD`, `HH:MM`, start < end, else 400; 404 if not the user's). Sets `pinned:true`, saves, `pushItem(slot)` (events.patch), then `replanAndSync`; 200 slot. |
| `DELETE /api/planner/slots/:id` | T009 | sets `skipped:true, pinned:false`, `removeItem(gcalEventId)`, unsets `gcalEventId`, saves, `replanAndSync` (the block is re-placed elsewhere); 200 `{ deleted: true }`. |

### Direct edits (AC4)
Every create/edit/delete route calls `pushItem`/`removeItem` inline (tasks already did; T007 swaps the helpers, events
PATCH gains title/date). Google failure never fails the request: the item is saved with `gcalSyncError`; deletes that
fail land in `user.google.pendingDeletes`. "Retry on next sync" = `POST /api/google/sync` / callback `syncAll`.
Tasks/events are all-day — there is no task/event time field; "time" edits apply to prep slots only.

### Planner churn fix (backlog H, T009)
`replanAndSync` today wipes **all** slots and their Google events whenever anything changes, and two concurrent
calls (React StrictMode double effect, mutation + `GET /api/planner`) both `deleteMany`+`insertMany` → duplicate
slots. AC4 makes every edit trigger this, so it's fixed in M2:
- `withUserLock(userId, fn)`: module-level `Map<userId, Promise>` chain; `replanAndSync` runs inside it.
  `// ponytail: in-process lock, single node process; move to a DB lock if we ever run >1 instance.`
- `replan` diffs instead of wiping. Key = `itemId|date|startTime|endTime|title` over non-pinned, non-skipped slots:
  matching old docs are kept (gcalEventId intact), unmatched old → deleted, new → inserted. Returns
  `{ slots /* kept+pinned+inserted, no skipped */, warnings, changed, removedSlots, addedSlots }`.
  `replanAndSync`: `removeItem` each removed, `pushItem` each added. No change → zero Google calls.
- Pinned slots: occupy their window, count toward the daily cap, and subtract their minutes from the item's need.
  Skipped slots: occupy their window only. Both are deleted when their item is gone / unflagged / completed / past.
- `GET /api/planner` keeps replanning (day rollover) — now a cheap no-op under lock + diff. Frontend untouched.

### Calendar switch (AC5, T010)
`moveToCalendar(user, newId)`: `old = user.google.calendarId`. If old: for each Task/Event (`dueDate >= today`) and
PrepSlot (`date >= today`, not skipped) with `gcalEventId` → `events.move({ calendarId: old, eventId, destination: newId })`
(`moved++`, id unchanged). On failure: push `{calendarId: old, eventId}` to `pendingDeletes`, unset `gcalEventId`,
set `gcalSyncError`, `failed++` (next sync deletes the old copy and inserts in the new calendar). Then
`user.google.calendarId = newId`, save. Past items are left in the old calendar. Only ids Julius stored are touched.

### Test strategy (M2)
- **googleapis is stubbed**: `tests/gcalMock.js` (T007):
  ```js
  const g = mockGoogle()   // sets GOOGLE_CLIENT_ID/SECRET, mock.method(google, 'calendar', () => g.api)
  g.calls                  // [{ method: 'events.insert', params }] in call order
  g.failNext(method, status = 500)   // next call of that method rejects with Error{ response:{ status } }
  g.calendars              // array backing calendarList.list; default [{id:'primary',summary:'me@gmail.com',accessRole:'owner',primary:true},
                           //   {id:'cal_julius',summary:'Project Julius',accessRole:'owner'}, {id:'cal_ro',summary:'Holidays',accessRole:'reader'}]
  await g.connect(user)    // user.google = {connected:true, accessToken:'a', refreshToken:'r', expiryDate: now+1h, calendarId:'cal_julius', email:'me@gmail.com'}; save
  g.restore()              // restore mock + env
  // api: events.{insert→{data:{id:'evt_<n>'}}, patch, delete, move→{data:{id:eventId}}},
  //      calendarList.list({minAccessRole:'writer'}) (filters owner/writer), calendars.{get, insert→{data:{id:'cal_<n>',summary}}}
  ```
  Without `g.connect`, users are unconnected and every gcal call is a no-op (existing tests unaffected).
- New test files per task (no two parallel tasks share a test file): `gcal.test.js` (T007), `settings.test.js` (T008),
  `planner.test.js` (T009), `google.test.js` (T010). Areas: `gcal`, `settings`, `planner`, `google`.
- Full suite unchanged: `cd backend && npm ci && npm test && cd ../frontend && npm ci && npm run build`.

## Key decisions (M2)
- `events.move` for calendar switch instead of SPEC's delete+recreate: one call, event ids unchanged, same "only
  Julius-owned ids" guarantee. Rejected: delete+insert (2 calls/item, id rewrite, more failure states).
- Account email from the OAuth `id_token` (`jwt.decode`) — no userinfo call to mock. Rejected: oauth2.userinfo.get.
- Prep-slot "delete" = skip (window stays busy, block re-placed elsewhere); "edit" = pin. Rejected: hard delete
  (replan would recreate the identical slot immediately).
- Quercus token stored plaintext on the User doc (single local user, Mongo on localhost). Rejected: encryption at rest (no key mgmt story yet).
- Test stub at `google.calendar` via `mock.method`, not DI. Verified: `mock.method(google,'calendar',…)` works on googleapis 159.

## Milestones
1. M1 ✅ T001–T006.
2. M2 ✅ T007–T012.
3. M3 (detailed below): Planning v2 — T013–T016.
4. M4: Gmail read-only → Claude Haiku extracts deadlines → user-confirmed events.
5. M5: "Tell Julius" chat. 6. M6: Study overview per PrepSlot. 7. M7: Habit blocks.

## Risks
- Live data: existing slots have no `pinned/skipped` (defaults false — fine). Existing tasks may hold gcalEventIds in
  "Project Julius"; first M2 replan with diffing keeps them.
- `id_token` only arrives when `openid` scope is granted — existing connection has no email until reconnect (UI shows "reconnect to see account").
- Frontend tasks (T011, T012) build against this doc only; `npm run build` doesn't exercise the API, so the reviewer must check request shapes by hand.

---

## M3 — Planning v2

```
 Quercus sync ──▶ routes/quercus.js ──▶ Task.updateMany(needsPrep=true unless needsPrepOverridden)   (T013)
 PATCH task {needsPrep} ──▶ routes/tasks.js ──▶ needsPrepOverridden = true                          (T013)
 replanAndSync(user) ──▶ replan(userId, { readBusy }) ──▶ gcal.readBusy ──▶ freebusy.query(primary + target)  (T014)
        │  busy seeds occupiedByDate → most-constrained-first order → base window → extend to 21d → overload  (T015)
        └──▶ GET /api/planner { slots, warnings, overload } ──▶ Planner overload panel; Settings busy status   (T016)
```

### Data model (T013)
```js
// Task
needsPrepOverridden: { type: Boolean, default: false },   // user set needsPrep explicitly; sync never touches it
```
No User fields (busy status is in memory, see T014).

### AC1 — prep for every Quercus item (T013)
- `PATCH /api/tasks/:id`: `'needsPrep' in req.body` → also `task.needsPrepOverridden = true`.
- `POST /api/quercus/sync` create: `needsPrep: !!item.dueDate` (no difficulty threshold). Update branch unchanged.
- After the upsert loop, before `replanAndSync`, **every** sync runs (this is the backfill — idempotent, no flag):
  ```js
  const today = new Date().toLocaleDateString('en-CA')   // local 'YYYY-MM-DD'
  await Task.updateMany(
    { userId, source: 'quercus', needsPrep: false, needsPrepOverridden: { $ne: true },
      completed: false, dueDate: { $gt: today } },
    { $set: { needsPrep: true } })
  ```
  Re-running changes nothing; the 11 manually flipped live tasks are already true (untouched); a user's
  explicit "no prep" (override) is never undone. Response shape unchanged.

### AC2 — busy times (T014)
`services/googleCalendar.js` additions:
```js
readBusy(user, fromKey, toKey) → Promise<null | { busyByDate: { [dateKey]: Array<[startMin, endMin]> }, error: string|null }>
  // null if !isActive(user). NEVER throws.
  // calendarApi(user).freebusy.query({ requestBody: {
  //   timeMin: <fromKey 00:00 local>.toISOString(), timeMax: <toKey+1 day 00:00 local>.toISOString(),
  //   timeZone: TIMEZONE, items: [...new Set(['primary', user.google.calendarId].filter(Boolean))].map(id => ({ id })) } })
  // For each data.calendars[id]: errors?.length → error part `${id}: ${errors[0].reason}` (other calendars still used);
  //   each busy {start, end} (ISO) → split at local midnights into [dateKey, startMin, endMin] pieces (day end = 1440);
  //   drop pieces equal to [0, 1440] (all-day events, incl. Julius's own all-day task entries); push into busyByDate.
  // error = joined parts or null. Whole call fails → { busyByDate: {}, error: err.message || 'Google Calendar error' }.
  // Always records lastBusyRead.set(String(user._id), { at: new Date(), error }).
busyStatus(user) → { on: isActive(user), lastReadAt: ISO string | null, error: string | null }
  // ponytail: in-memory per process; resets on restart until the next planner read.
```
- **Excluding Julius's own events**: `toGcalEvent` and `toGcalSlotEvent` add `transparency: 'transparent'` → freebusy
  ignores them. Legacy (opaque) Julius slots self-heal: the first M3 replan sees them busy, moves those blocks
  (old Google events deleted, new transparent ones inserted), the next replan settles. Legacy all-day task events are
  dropped by the all-day rule. `POST /api/google/sync` patches everything transparent immediately.
- `GET /api/settings` `.google` gains `busy: gcal.busyStatus(user)`.
- `tests/gcalMock.js` additions:
  ```js
  g.busy        // { [calendarId]: [{ start: ISO, end: ISO }] }  backing freebusy.query (default {})
  g.busyErrors  // { [calendarId]: [{ domain: 'global', reason: 'notFound' }] } (default {})
  g.addBusy(dateKey, 'HH:MM', 'HH:MM', calendarId = 'primary')  // pushes a local-time block onto g.busy[calendarId]
  // api.freebusy.query({ requestBody }) → { data: { calendars: { [id]: { busy: g.busy[id] ?? [], errors?: g.busyErrors[id] } } } }
  //   one entry per requestBody.items id; recorded in g.calls as 'freebusy.query'; g.failNext('freebusy.query') works.
  ```

### AC3/AC4 — scheduler v2 (T015)
`replan(userId, { readBusy } = {})` — `readBusy?: (fromKey, toKey) => Promise<null | {busyByDate, error}>`.
`replanAndSync(user)` passes `(from, to) => gcal.readBusy(user, from, to)`. Unit tests may pass a fake or nothing.
1. Load as today. If items exist and `readBusy`: `res = await readBusy(todayKey, addDays(maxDueDate, -1))` inside
   try/catch (a throw counts as `{ error: err.message }`). `res?.error` → warning
   `"Couldn't read Google busy times (<error>) — planned without them."`. Busy pieces are pushed into
   `occupiedByDate` (they do **not** count toward `usedByDate` / the daily cap). Then pinned/skipped as today.
2. Per item: `remaining` as today; `baseDays` = due−1 back to lookback (difficulty / 14 for events), never before
   today (as today); `extraDays` = the days before `baseDays` back to due−21, never before today, nearest-to-due first.
3. **Order (AC3)** — computed once, after seeding busy + pinned, before any placement:
   `capacity(day) = min(Σ freeIntervals(day) lengths, dailyCap − (usedByDate[day] ?? 0))` floored at 0;
   `ratio = Σ capacity(baseDays) / remaining` (remaining < 30 → skip item). Sort ascending by ratio, then `dueDate`
   asc, then `difficulty ?? 3` desc. Replaces the current due-date sort.
4. Place: existing pass 0 (preferred) + all-day passes on `baseDays`. If `remaining >= 30`, run all-day passes over
   `extraDays` (AC4). Still `>= 30` → overload entry. The `Could not fit…` warning is removed (overload replaces it).
5. Return gains `overload`:
   ```js
   overload: [{ date,             // the due date shared by the unfit items, ascending
                neededHours,      // Σ requested hours of those items
                availableHours,   // Σ hours they actually got (placed + pinned)
                items: [{ id, type /* 'task'|'event' */, title, dueDate, neededHours, placedHours }] }]
   // hours rounded to 1 decimal; [] when everything fits
   ```
- `GET /api/planner` → `{ slots, warnings, overload }`.
- Slot diffing, lock, pinned/skipped semantics unchanged.

### Frontend (T016)
- `App.jsx`: `refreshPlan` also stores `overload ?? []` (tolerate a backend without it) → `<Planner overload={…}>`.
- `Planner.jsx`: when `overload.length`, a panel above warnings: per entry "<formatted date>: needs Xh, only Yh fit",
  the items (title, placedHours/neededHours), and the hint "Raise your daily limit or widen working hours (rules
  below)". Existing `warnings` list stays (now carries the busy-read failure).
- `Settings.jsx` Google card: "Busy times: On · last read <time>" / "Off — connect Google" / error text, from
  `settings.google.busy` (absent → render nothing).

### Test strategy (M3)
- Test files: `quercus.test.js` + `tasks.test.js` (T013), `gcal.test.js` + `settings.test.js` (T014),
  `scheduler.test.js` + `planner.test.js` (T015). Mock changes only in `gcalMock.js` (T014; T015 depends on it).
- With Google connected every replan now makes one `freebusy.query`; tests that assert "zero Google calls" count
  `events.*` calls instead (planner.test.js "unchanged plan" test, T015).
- AC6 lives in `planner.test.js` with dates relative to today (not hard-coded 2026-12-06).

## Key decisions (M3)
- Backfill = idempotent `updateMany` on every sync, guarded by `needsPrepOverridden`. Rejected: one-time flag on User /
  startup migration (more code, and a flag can't tell pre-M3 explicit un-flags apart either).
- Own-event exclusion via `transparency: 'transparent'` + dropping all-day busy. Rejected: subtracting own slot
  intervals (would also hide a real meeting placed on top of a slot); events.list per calendar (SPEC says freebusy).
- Constraint ratio computed once up front (static), not re-sorted after each placement.
- Overload grouped by due date ("the day that's overloaded" = the day the unfit work is due).
- Busy status kept in memory. Rejected: User fields (schema change for a status line).

## Risks (M3)
- Making Julius events transparent means prep blocks no longer show as "busy" to people viewing the user's
  calendar (matters only if the target calendar is primary/shared).
- One-time slot churn on the first M3 replan (legacy opaque slots move once, then settle).
- Real all-day busy events (vacation) are ignored by the planner. `ponytail:` comment in readBusy; upgrade = keep
  all-day blocks from calendars other than the target.
- Horizon = today..latest due − 1 in one freebusy call; a task due months out widens the query (no cap).
- Pre-M3 explicit un-flags of Quercus tasks (no override recorded) get re-flagged on first sync.
