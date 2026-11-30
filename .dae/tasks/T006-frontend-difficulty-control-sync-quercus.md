---
id: T006
title: Frontend: difficulty control + Sync Quercus button
state: merged
deps: T001
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd frontend && npm ci && npm run build
---

## Goal
Surface M1 in the UI: show each task's difficulty with an override control, let new tasks pick difficulty with
prep hours optional (blank = auto), and add a "Sync Quercus" button that shows created/updated/unchanged counts.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes (build only; build against the API contract — backend need not be merged)
- [ ] TaskList: difficulty badge (1–5) per task + `<select>` override → `PATCH /api/tasks/:id { difficulty }` via new `onSetDifficulty(task, n)` prop; flag tooltip shows "auto" when `prepHours == null`; Quercus tasks show `quercus.courseCode`
- [ ] TaskForm: difficulty select (default 3); prep hours input optional — blank sends no `prepHours`
- [ ] New `components/QuercusSync/QuercusSync.jsx` (+ `.scss`): button → `apiFetch('/api/quercus/sync', { method: 'POST' })`; shows "N created · N updated · N unchanged" or the `error` message; disables while running; calls `onSynced()` prop afterwards
- [ ] App.jsx: wires `onSetDifficulty` (then `refreshPlan()`), mounts `<QuercusSync onSynced={loadData} />` on the tasks view
- [ ] `npm run lint` has no new errors in touched files

## Context
- Files touched: `frontend/src/App.jsx`, `frontend/src/components/TaskList/TaskList.jsx`, `frontend/src/components/TaskList/TaskList.scss`, `frontend/src/components/TaskForm/TaskForm.jsx`, `frontend/src/components/QuercusSync/QuercusSync.jsx` (new), `frontend/src/components/QuercusSync/QuercusSync.scss` (new)
- Reuse `apiFetch`/`withId` from `src/api.js`, SCSS variables/mixins from `src/styles/`; follow GoogleSync component's pattern.
- Interfaces: ARCH Modules rows for tasks.js and routes/quercus.js (request/response shapes).

## Log

- 11-29 19:42 merged by queue, tests green