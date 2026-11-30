---
id: T012
title: Frontend inline edits: task/event title+date, prep slot move/skip, sync-error badge
state: merged
deps: T011
milestone: 2
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd frontend && npm ci && npm run build
delegate: 71027508
---

## Goal
Let the user edit in Julius what AC4 pushes to Google: task title/due date, event title/date, prep slot date/time
(and delete = skip), and surface `gcalSyncError` on items.

## Acceptance (done = all true)
- [ ] `test:` (`npm run build`) passes
- [ ] TaskList: inline edit (pencil → title input + `<input type="date">`, Save/Cancel) → `PATCH /api/tasks/:id {title, dueDate}`; also fix the T006 nit: don't render the courseCode chip when the title already starts with `"<courseCode>: "`
- [ ] Documents: same inline edit for events → `PATCH /api/events/:id {title, dueDate}`
- [ ] Planner: each slot gets edit (date + start/end `<input type="time">`) → `PATCH /api/planner/slots/:id {date, startTime, endTime}`, and delete → `DELETE /api/planner/slots/:id`; pinned slots show a pin marker
- [ ] Any task/event/slot with `gcalSyncError` shows a small warning icon with the message as `title` tooltip
- [ ] `App.jsx` gets `updateTask(id, patch)`, `updateEvent(id, patch)`, `updateSlot(id, patch)`, `skipSlot(id)` handlers (each followed by `refreshPlan()`), passed as props `onUpdateTask` / `onUpdateEvent` / `onUpdateSlot` + `onSkipSlot`
- [ ] Shapes match ARCH routes table exactly (reviewer checks by hand)

## Context
- Files touched: `frontend/src/App.jsx`, `frontend/src/components/TaskList/TaskList.jsx`, `TaskList.scss`,
  `frontend/src/components/Documents/Documents.jsx`, `Documents.scss`, `frontend/src/components/Planner/Planner.jsx`, `Planner.scss`
- Depends on T011 only because both edit `App.jsx`. Don't touch `Calendar.jsx` (read-only views stay as-is).
- Interfaces: ARCH routes table rows `PATCH /api/events/:id`, `/api/planner/slots/:id`; existing `PATCH /api/tasks/:id`.

## Log

- Liaison (from T011 review): App.jsx should open the Settings tab when the URL has `?google=` (OAuth return), so the result message shows without a click.

- 11-29 20:18 merged by queue, tests green; changed files outside 'Files touched': frontend/src/components/Documents/Documents.scss, frontend/src/components/Planner/Planner.scss, frontend/src/components/TaskList/TaskList.scss