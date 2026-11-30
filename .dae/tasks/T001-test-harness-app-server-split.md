---
id: T001
title: Test harness + app/server split
state: merged
deps: 
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test
---

## Goal
There are no tests and `server.js` connects/listens on import. Make the backend testable: split the Express app
out of `server.js`, add a `node:test` + `mongodb-memory-server` harness with shared helpers, a smoke test, and a
stub Quercus route so later tasks never edit `app.js`.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes with no `.env`, no network beyond `npm ci`
- [ ] `backend/app.js` exports the app (all existing routers + error handler, identical behaviour), no connect/listen
- [ ] `backend/server.js` = dotenv + JWT_SECRET check + `mongoose.connect` + `require('./app').listen(PORT)`; `npm start` still works
- [ ] `app.js` mounts `app.use('/api/quercus', auth, require('./routes/quercus'))`; `routes/quercus.js` stub: `POST /sync` → 501 `{ error: 'Not implemented' }`
- [ ] `package.json`: devDep `mongodb-memory-server`, `"test": "node --test"`
- [ ] `tests/helpers.js` exactly per ARCH "Test strategy" (`setup() → { request, makeUser, reset, teardown }`; `request` uses `fetch` captured at module load so tests may mock `globalThis.fetch`)
- [ ] `tests/smoke.test.js` (`describe('smoke')`): GET /api/health → 200; GET /api/tasks without token → 401; with `makeUser()` token → 200 `[]`; POST /api/quercus/sync with token → 501

## Context
- Files touched: `backend/app.js` (new), `backend/server.js`, `backend/routes/quercus.js` (new stub), `backend/package.json`, `backend/package-lock.json`, `backend/tests/helpers.js` (new), `backend/tests/smoke.test.js` (new)
- Interfaces to respect (from ARCH.md): Modules table rows for app.js/server.js/helpers; Test strategy section.
- Node 22 on the server (`~/.local/node/bin`). Keep CommonJS.

## Log

- 11-29 19:39 merged by queue, tests green