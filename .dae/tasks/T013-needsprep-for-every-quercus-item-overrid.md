---
id: T013
title: needsPrep for every Quercus item + override flag + idempotent backfill on sync
state: merged
deps: 
milestone: 3
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern="quercus|tasks"
delegate: 2ec60fc1
---

## Goal
AC1: every incomplete Quercus item with a future due date gets prep, regardless of difficulty, and a user's explicit
needsPrep choice survives re-sync. The backfill for existing tasks is the same idempotent rule run on every sync.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes, and the full `npm test` stays green
- [ ] `Task.needsPrepOverridden: { type: Boolean, default: false }`
- [ ] `PATCH /api/tasks/:id` with `needsPrep` in the body (true or false) sets `needsPrepOverridden = true`; other fields don't
- [ ] Sync create: `needsPrep: !!item.dueDate` (difficulty-1 quiz with a due date → true; no due date → false)
- [ ] After the upsert loop, before `replanAndSync`: the `Task.updateMany` from ARCH "AC1" (source quercus, needsPrep false,
      override ≠ true, incomplete, dueDate > local today via `new Date().toLocaleDateString('en-CA')`) → needsPrep true.
      Runs on every sync, also for tasks Canvas reports unchanged
- [ ] Tests (quercus.test.js): d1 quiz with future due → needsPrep true; existing quercus task needsPrep:false (not
      overridden, future, incomplete) → true after a sync where Canvas reports it unchanged; overridden false stays false;
      completed and past-due tasks untouched; a second sync changes nothing (idempotent)
- [ ] Tests (tasks.test.js): PATCH needsPrep → needsPrepOverridden true; PATCH title only → stays false

## Context
- Files touched: `backend/models/Task.js`, `backend/routes/tasks.js`, `backend/routes/quercus.js`,
  `backend/tests/quercus.test.js`, `backend/tests/tasks.test.js`
- Interfaces: ARCH.md "M3 → Data model", "AC1". Response shape of sync unchanged.
- Live DB: 11 tasks were flipped to needsPrep:true by hand (no override field) — the filter `needsPrep:false` leaves
  them alone. No User flag / startup migration (ARCH key decision).
- Existing assertions at quercus.test.js:138-149 should still hold (103 has no due date → false).

## Log

- 11-29 20:41 merged by queue, tests green