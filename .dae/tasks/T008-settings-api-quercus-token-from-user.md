---
id: T008
title: Settings API + Quercus token from user
state: merged
deps: T007
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test
delegate: 7c02396e
---

## Goal
Let the user save their Quercus token/base URL on their account (masked on read) and expose a single settings
read endpoint the Settings tab uses; Quercus sync uses the saved token, falling back to env.

## Acceptance (done = all true)
- [ ] `test:` passes, no network, no `.env`
- [ ] `GET /api/settings`, `PUT /api/settings/quercus`, `POST /api/quercus/sync` token resolution exactly per ARCH routes table
- [ ] The full token never appears in any response (assert on raw body text in tests)
- [ ] `tests/settings.test.js` (`describe('settings')`): GET defaults (token null, tokenSource null; env token → `'env'` + masked);
      PUT token → GET shows `••••` + last 4 and `tokenSource:'user'`; PUT `token:''` clears; bad baseUrl (`ftp://x`, `nope`) → 400;
      trailing slash stripped; sync with saved token sends `Authorization: Bearer <saved>` to the saved baseUrl (mock `globalThis.fetch`, check the URL/header);
      no user token + env token → env used; neither → 400 with the new message; `google` block reflects `g.connect(user)` from `tests/gcalMock.js` (email, calendarId, connected)
- [ ] `tests/smoke.test.js` 400 assertion updated to the new message; `tests/quercus.test.js` still passes (its `/QUERCUS_TOKEN/` regex matches the new message — don't edit it unless needed)

## Context
- Files touched: `backend/routes/settings.js` (new), `backend/app.js` (mount `app.use('/api/settings', auth, require('./routes/settings'))`),
  `backend/routes/quercus.js` (token/baseUrl resolution only; load the user before the token check), `backend/tests/settings.test.js` (new),
  `backend/tests/smoke.test.js` (one assertion)
- Read-only use of `tests/gcalMock.js` and `gcal.isConfigured` (T007). User model fields already added by T007 — don't edit models.
- Interfaces: ARCH routes table rows `GET /api/settings`, `PUT /api/settings/quercus`, `POST /api/quercus/sync`.

## Log

- 11-29 20:12 merged by queue, tests green