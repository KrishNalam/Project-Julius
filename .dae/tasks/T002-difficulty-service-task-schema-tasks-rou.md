---
id: T002
title: Difficulty service + Task schema + tasks routes
state: merged
deps: T001
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern='difficulty|tasks'
---

## Goal
Introduce task difficulty (1–5) with its pure math, the Task schema changes, and difficulty/prepHours handling
in the tasks routes. Quercus sync (T004) and the scheduler (T005) build on these.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes
- [ ] `services/difficulty.js` exports `deriveDifficulty`, `prepHoursFor`, `lookbackDaysFor` exactly per ARCH "Difficulty rules"
- [ ] `models/Task.js` per ARCH "Data model" (prepHours default null, difficulty, difficultyOverridden, source, quercus subdoc, partial unique index)
- [ ] POST /api/tasks: optional `difficulty` (default 3), `prepHours` omitted → null (remove the `= 1` default)
- [ ] PATCH /api/tasks/:id: `difficulty` allowed → sets `difficultyOverridden = true`; `prepHours: null` clears to auto; difficulty not an integer 1–5 → 400 `{ error }`
- [ ] `tests/difficulty.test.js` (`describe('difficulty')`): every rule row incl. boundaries (weight 4.9/5/10/15/20, keyword "Midterm 2", quiz w/ unknown weight, unknown weight non-quiz), both lookup tables
- [ ] `tests/tasks.test.js` (`describe('tasks')`): create defaults (difficulty 3, prepHours null), PATCH difficulty sets override flag, invalid difficulty → 400, PATCH prepHours null

## Context
- Files touched: `backend/services/difficulty.js` (new), `backend/models/Task.js`, `backend/routes/tasks.js`, `backend/tests/difficulty.test.js` (new), `backend/tests/tasks.test.js` (new)
- Do NOT edit `services/scheduler.js` (T005 owns it). Note: until T005 lands, scheduler treats `prepHours: null` as 1h via `?? 1` — that's fine.
- Interfaces: ARCH Modules rows for difficulty.js / Task.js / tasks.js; "Difficulty rules"; "Data model". Use `tests/helpers.js` from T001.

## Log

- 11-29 19:43 merged by queue, tests green