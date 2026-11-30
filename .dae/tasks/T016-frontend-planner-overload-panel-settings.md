---
id: T016
title: Frontend: Planner overload panel + Settings busy-time status
state: merged
deps: 
milestone: 3
machine: erebus
model: claude-sonnet-5-5
rounds: 0
test: cd frontend && npm ci && npm run build
delegate: e397c979
---

## Goal
AC5: show overload warnings (affected items + a hint) in the Planner and busy-time status in Settings.

## Acceptance (done = all true)
- [ ] `test:` (`npm run build`) passes
- [ ] `App.jsx`: `refreshPlan` stores `overload ?? []` in state and passes `overload` to `<Planner>`
- [ ] `Planner.jsx`: overload panel exactly as ARCH "M3 → Frontend" (date via existing `formatDueDate`, needed vs fit
      hours, item titles with placedHours/neededHours, hint "Raise your daily limit or widen working hours (rules below)");
      hidden when empty; existing warnings list unchanged
- [ ] `Settings.jsx` Google card: busy-time line from `settings.google.busy` — on + lastReadAt (local time) / "Off —
      connect Google" / error text; renders nothing if `busy` is absent
- [ ] Must not break against a backend without M3 fields (`overload`, `google.busy` missing) — the live app tracks main

## Context
- Files touched: `frontend/src/App.jsx`, `frontend/src/components/Planner/Planner.jsx`,
  `frontend/src/components/Planner/Planner.scss`, `frontend/src/components/Settings/Settings.jsx`,
  `frontend/src/components/Settings/Settings.scss`
- Interfaces: ARCH.md "AC3/AC4 step 5" (overload shape), "AC2" (`busyStatus` shape). Build checks no API shapes —
  reviewer checks by hand. No deps so it can build in parallel; Liaison holds the merge until T014 + T015 are merged
  (LESSONS M2).

## Log

- 11-29 20:40 PASS; merge held until T014+T015 merged
- 11-29 20:48 merged by queue, tests green