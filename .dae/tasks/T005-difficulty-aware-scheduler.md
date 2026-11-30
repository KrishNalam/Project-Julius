---
id: T005
title: Difficulty-aware scheduler
state: merged
deps: T002
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 1
test: cd backend && npm ci && npm test -- --test-name-pattern=scheduler
---

## Goal
Make prep planning difficulty-aware: prep amount precedence (keyword rule > manual prepHours > difficulty),
difficulty-scaled lookback, and blocks spread across the window instead of clustered before the due date.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes
- [ ] `prepMinutesFor` and lookback/spread exactly per ARCH "Scheduler changes"; `replan`/`replanAndSync` signatures unchanged; also export `prepMinutesFor`, `buildConfig`
- [ ] Events: unchanged (prepHours from schema, 14-day lookback)
- [ ] `tests/scheduler.test.js` (`describe('scheduler')`), due dates ≥ 20 days out relative to today:
  - precedence: keyword rule beats manual beats difficulty (unit-test `prepMinutesFor`)
  - difficulty 5, prepHours null → 10h scheduled, no slot earlier than due−14
  - difficulty 1 → 1h, slot within due−2..due−1
  - difficulty 3 (4h) → slots on due−1, due−3, due−5, due−7
  - existing warning still produced when a daily-cap rule makes it unfittable

## Context
- Files touched: `backend/services/scheduler.js`, `backend/tests/scheduler.test.js` (new)
- Import `prepHoursFor`, `lookbackDaysFor` from `services/difficulty.js` (T002). Don't edit models or routes.
- Interfaces: ARCH "Scheduler changes", "Difficulty rules".

## Log

- 11-29 19:47 BLOCK r1: scheduler.js:207 pass-0 break skips fallback to all days when preferred days are full
- 11-29 19:50 merged by queue, tests green