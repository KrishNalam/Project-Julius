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

### Data model (T008 unless noted)
```js
// Task, Event, PrepSlot
gcalSyncError: { type: String, default: null },        // last Google error message; null = in sync
// User
quercus: { token: String, baseUrl: String },            // never returned unmasked
google: { …existing, email: String,
          pendingDeletes: [{ calendarId: String, eventId: String, _id: false }] },
// PrepSlot (T010)
pinned:  { type: Boolean, default: false },             // user moved it; replan keeps it as-is
skipped: { type: Boolean, default: false },             // user deleted it; keeps its window busy, hidden from API
```

### `services/googleCalendar.js` (T008; T011 appends listCalendars/moveToCalendar)
Replaces `trySync`, `upsertItem`, `upsertSlot`, `deleteItem`, `ensureCalendar` (all removed; T008 converts every caller).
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
// T011:
listCalendars(user) → Promise<[{ id, summary, primary: bool }]>   // calendarList.list({ minAccessRole: 'writer' }).data.items
moveToCalendar(user, newId) → Promise<{ moved, failed }>          // see AC5 below
```
Error status read as `err.response?.status ?? err.status ?? err.code` (gaxios). `CALENDAR_NAME` stays `'Project Julius'`
(the live account already has it; SPEC's "Julius" label is UI text only).

### Routes
| Route | Owner | Contract |
|---|---|---|
| `GET /api/settings` | T009 | 200 `{ quercus: { baseUrl, token: '••••abcd'\|null, tokenSource: 'user'\|'env'\|null }, google: { configured, connected, email: string\|null, calendarId: string\|null } }`. `baseUrl` = saved \|\| env `QUERCUS_BASE_URL` \|\| `https://q.utoronto.ca`. Mask = `'••••' + token.slice(-4)`. |
| `PUT /api/settings/quercus` | T009 | body `{ token?, baseUrl? }`; omitted = unchanged, `''`/`null` = clear; token trimmed; baseUrl must parse with `new URL` and be http/https (else 400 `{error}`), trailing `/` stripped. 200 → same object as GET `.quercus`. |
| `POST /api/quercus/sync` | T009 | token = `user.quercus.token \|\| env QUERCUS_TOKEN`; baseUrl as above. Neither → 400 `{ error: 'No Quercus token — add one in Settings or set QUERCUS_TOKEN in backend/.env' }`. Rest unchanged. |
| `GET /api/google/status` | T011 | `{ configured, connected, email, calendarId }` |
| `GET /api/google/auth-url` | T011 | `prompt: 'select_account consent'`, scopes `calendar` + `openid` + `email`. |
| `GET /api/google/callback` | T011 | email = `jwt.decode(tokens.id_token)?.email` (no extra Google call). If email ≠ stored `google.email` → clear `calendarId` + `pendingDeletes`. Save email, then `syncAll`. |
| `DELETE /api/google/disconnect` | T011 | clears tokens + `connected:false`, **keeps** `email` + `calendarId` (same-account reconnect keeps the chosen calendar). "Switch account" in UI = disconnect → auth-url. |
| `GET /api/google/calendars` | T011 | not connected → 400. 200 `{ calendars: [{id, summary, primary}], selected: calendarId\|null }`. Google error → 502 `{error}`. |
| `PUT /api/google/calendar` | T011 | body `{ calendarId }`; `'new'` → `calendars.insert({summary:'Project Julius'})`; otherwise must be in `listCalendars` → else 400. Same as current → 200 `{calendarId, moved:0, failed:0}`. Else `moveToCalendar`, save, 200 `{ calendarId, moved, failed }`. |
| `POST /api/google/sync` | T008 | 200 `{ synced, failed }` (not connected → 400 as today). |
| `PATCH /api/events/:id` | T008 | now also accepts `title` (non-empty) and `dueDate` (`YYYY-MM-DD`, else 400); pushes to Google when either changes. |
| `GET /api/planner` | T010 | unchanged shape `{slots, warnings}`; slots exclude `skipped`. |
| `PATCH /api/planner/slots/:id` | T010 | body `{ date?, startTime?, endTime? }` (`YYYY-MM-DD`, `HH:MM`, start < end, else 400; 404 if not the user's). Sets `pinned:true`, saves, `pushItem(slot)` (events.patch), then `replanAndSync`; 200 slot. |
| `DELETE /api/planner/slots/:id` | T010 | sets `skipped:true, pinned:false`, `removeItem(gcalEventId)`, unsets `gcalEventId`, saves, `replanAndSync` (the block is re-placed elsewhere); 200 `{ deleted: true }`. |

### Direct edits (AC4)
Every create/edit/delete route calls `pushItem`/`removeItem` inline (tasks already did; T008 swaps the helpers, events
PATCH gains title/date). Google failure never fails the request: the item is saved with `gcalSyncError`; deletes that
fail land in `user.google.pendingDeletes`. "Retry on next sync" = `POST /api/google/sync` / callback `syncAll`.
Tasks/events are all-day — there is no task/event time field; "time" edits apply to prep slots only.

### Planner churn fix (backlog H, T010)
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

### Calendar switch (AC5, T011)
`moveToCalendar(user, newId)`: `old = user.google.calendarId`. If old: for each Task/Event (`dueDate >= today`) and
PrepSlot (`date >= today`, not skipped) with `gcalEventId` → `events.move({ calendarId: old, eventId, destination: newId })`
(`moved++`, id unchanged). On failure: push `{calendarId: old, eventId}` to `pendingDeletes`, unset `gcalEventId`,
set `gcalSyncError`, `failed++` (next sync deletes the old copy and inserts in the new calendar). Then
`user.google.calendarId = newId`, save. Past items are left in the old calendar. Only ids Julius stored are touched.

### Test strategy (M2)
- **googleapis is stubbed**: `tests/gcalMock.js` (T008):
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
- New test files per task (no two parallel tasks share a test file): `gcal.test.js` (T008), `settings.test.js` (T009),
  `planner.test.js` (T010), `google.test.js` (T011). Areas: `gcal`, `settings`, `planner`, `google`.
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
2. M2 (detailed): Settings UI + direct Google Calendar control — T008–T013.
3. M3: Gmail read-only → Claude Haiku extracts deadlines → user-confirmed events.
4. M4: "Tell Julius" chat → rules/overrides via Claude tool calls.
5. M5: Study overview per PrepSlot.
6. M6: Habit blocks as flexible recurring rules.

## Risks
- Live data: existing slots have no `pinned/skipped` (defaults false — fine). Existing tasks may hold gcalEventIds in
  "Project Julius"; first M2 replan with diffing keeps them.
- `id_token` only arrives when `openid` scope is granted — existing connection has no email until reconnect (UI shows "reconnect to see account").
- Frontend tasks (T012, T013) build against this doc only; `npm run build` doesn't exercise the API, so the reviewer must check request shapes by hand.
