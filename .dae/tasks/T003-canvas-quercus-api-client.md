---
id: T003
title: Canvas (Quercus) API client
state: merged
deps: T001
milestone: 1
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd backend && npm ci && npm test -- --test-name-pattern=canvas
---

## Goal
A self-contained Canvas REST client for Quercus: paginated GETs, error mapping, and normalization of active
courses' assignments/quizzes into `Item`s with effective weight. No DB, no Express, no env reads.

## Acceptance (done = all true)
- [ ] `test:` command in frontmatter passes, no network (all Canvas calls mocked with `mock.method(globalThis, 'fetch', …)`)
- [ ] `services/quercus.js` exports `QuercusError`, `canvasGetAll`, `fetchQuercusItems` exactly per ARCH "Canvas (Quercus) contract"
- [ ] Calls `globalThis.fetch` at call time (not a captured reference) with `Authorization: Bearer <token>`
- [ ] Follows `Link` rel="next" across ≥2 pages; skips unpublished assignments; `dueDate` = local `YYYY-MM-DD` of `due_at` or `''`
- [ ] `weight` = groupWeight × points / Σpoints(published in group); `groupWeight`/`weight` null when `apply_assignment_group_weights` is false or Σpoints is 0
- [ ] Error mapping: Canvas 401 → QuercusError 401; other 4xx/5xx → 502; fetch rejects → 502
- [ ] `tests/canvas.test.js` (`describe('canvas')`) covers pagination, normalization (incl. effective weight + quiz detection), each error mapping

- [ ] Classic quizzes: fetch items from `/assignments` only (quizzes show up there with `quiz_id` / submission_types `online_quiz`); do NOT also call `/quizzes` — avoids duplicate items and per-course 404s when Quizzes is disabled. Test: an assignment with `quiz_id` yields exactly one item, typed as quiz.
- [ ] A single course returning 403/404 is skipped (reported in a `skipped` list), not fatal; only token-level 401 or 5xx/network fail the whole fetch.

## Context
- Files touched: `backend/services/quercus.js` (new), `backend/tests/canvas.test.js` (new)
- Doesn't need the DB; don't call `setup()` from helpers.
- Interfaces: ARCH "Canvas (Quercus) contract" (endpoints, fields, Item shape, error messages).

## Log

- 11-29 19:42 merged by queue, tests green