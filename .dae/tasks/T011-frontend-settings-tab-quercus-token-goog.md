---
id: T011
title: Frontend Settings tab (Quercus token, Google account, calendar picker)
state: merged
deps: 
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd frontend && npm ci && npm run build
delegate: b4b5da29
---

## Goal
Add a Settings tab: Quercus token + base URL form (masked token shown), Google connection card (status, connected
email, Connect / Switch account / Disconnect / Sync now), and a target-calendar picker with "Create 'Julius' calendar".

## Acceptance (done = all true)
- [ ] `test:` (`npm run build`) passes with no new warnings-as-errors
- [ ] New nav tab "Settings" (lucide `Settings` icon) in `App.jsx`; `view === 'settings'` renders `<Settings onQuercusSaved={loadData} />`
- [ ] Settings loads `GET /api/settings`; Quercus form `PUT /api/settings/quercus` with `{token, baseUrl}` (token input is `type="password"`, empty field = leave unchanged, separate "Clear token" button sends `token: ''`); shows `token` mask + `tokenSource` ("from .env" when `'env'`)
- [ ] Google card: not configured → note; connected → email (or "reconnect to see account" when null), "Sync now" (`POST /api/google/sync`, shows `synced`/`failed`), "Switch account" (DELETE `/api/google/disconnect` then GET `/api/google/auth-url` → redirect), "Disconnect"; not connected → "Connect Google" (auth-url → redirect). Handles `?google=connected|denied|error` return (logic moved from GoogleSync)
- [ ] Calendar picker (connected only): `GET /api/google/calendars` → `<select>` of `summary` (primary marked) + option value `new` labelled "Create 'Julius' calendar"; Save → `PUT /api/google/calendar {calendarId}` → message "Moved N events" (+ "N failed — will retry on next sync" when failed > 0)
- [ ] `GoogleSync` component removed (folder deleted, import + usage in Calendar view removed) — Settings replaces it
- [ ] Request/response shapes match ARCH routes table exactly (reviewer checks by hand — the build can't)

## Context
- Files touched: `frontend/src/components/Settings/Settings.jsx` (new), `frontend/src/components/Settings/Settings.scss` (new),
  `frontend/src/App.jsx` (nav button, view branch, remove GoogleSync import/usage), `frontend/src/components/GoogleSync/` (delete both files)
- Reuse `apiFetch` from `src/api.js` and the visual style of `GoogleSync.scss` / `QuercusSync`.
- No backend dependency for the build; backend lands in T008/T010 in parallel.
- Interfaces: ARCH routes table (settings + google rows).

## Log

- 11-29 20:07 PASS; merge held until T008+T010 merged (live app tracks main)
- 11-29 20:13 merged by queue, tests green