---
id: T015
title: Scheduler v2: busy-aware, most-constrained-first, 21-day overflow, overload report
state: merged
deps: T014
milestone: 3
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern="scheduler|planner"
delegate: 9dd53ae2
---

## Goal
AC2–AC4, AC6: the scheduler avoids Google busy time, places the most constrained items first, extends a window up to
21 days before giving up, and reports what still doesn't fit as per-day overload in `GET /api/planner`.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes, and the full `npm test` stays green
- [ ] `replan(userId, { readBusy })` / `replanAndSync` / `GET /api/planner { slots, warnings, overload }` exactly as
      ARCH "M3 → AC3/AC4 — scheduler v2" steps 1–5 (busy doesn't count toward the cap; static ratio order with tie-breaks;
      extraDays back to due−21 never before today; `Could not fit` warning removed; overload shape exact)
- [ ] Google failure (`g.failNext('freebusy.query')`) → 200, plan still made, one warning starting `Couldn't read Google busy times`
- [ ] AC6 test (planner.test.js, connected, default 4h cap): 10 difficulty-1 tasks due `dayKey(7)`; `g.addBusy` 09:00–13:00
      on `dayKey(5)` and `dayKey(6)` (primary) and 14:00–15:00 on `dayKey(6)` (cal_julius) → every task has ≥ 60 min of
      slots, no slot overlaps a busy block, `overload` is `[]`, one `freebusy.query` per replan with items primary + cal_julius
- [ ] Constrained-first test (scheduler.test.js, no Google): daily-cap 1h rule; L = difficulty 3, prepHours 3, due
      `dayKey(4)`; Q = difficulty 1, prepHours 2, due `dayKey(5)` → Q's two slots are on `dayKey(3)` and `dayKey(4)`
      (its base window); L gets 3h on `dayKey(0..2)`; no overload. (Old due-date order puts Q partly outside its window.)
- [ ] Extension test: difficulty-1 task with due−1 and due−2 fully blocked → placed on due−3, no overload; a task due
      tomorrow with today fully blocked → overload entry `{date: due, neededHours: 1, availableHours: 0, items:[…]}`
- [ ] Convert scheduler.test.js "warns when a daily-cap rule makes the prep unfittable" to assert `overload` (not warnings)
- [ ] planner.test.js "an unchanged plan makes zero Google calls" → asserts zero `events.*` calls (freebusy is expected)
- [ ] Existing pinned/skipped/diff tests still pass unchanged

## Context
- Files touched: `backend/services/scheduler.js`, `backend/routes/planner.js`, `backend/tests/scheduler.test.js`,
  `backend/tests/planner.test.js`
- Interfaces: ARCH.md "M3 → AC3/AC4"; consumes `gcal.readBusy` and gcalMock `g.addBusy`/`failNext` from T014 (dependency).
- Reuse `freeIntervals` for capacity (busy seeded into `occupiedByDate` makes it busy-aware for free).
- Real case being designed for: 10 difficulty-1 quizzes due 2026-12-06 with a 4h cap — the 2-day d1 window holds 8h,
  so 2 overflowed before; the 21-day extension must place them.

## Log

- 11-29 20:47 merged by queue, tests green