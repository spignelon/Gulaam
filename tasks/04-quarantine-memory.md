# 04 — Quarantine memory

- **Status:** todo
- **Depends on:** 02
- **Branch:** `task/04-quarantine-memory`
- **Plan reference:** PLAN.md §4 (Mutation Judge); CLAUDE.md §4.4

## Goal
A durable record of files Gulaam gave up on, so later cycles skip them and the Morning Report can explain why.

## Deliverables
- `src/state/quarantineMemory.ts`: thin wrapper over `@future-agi/omega-memory` with `quarantine(file, reason)`, `isQuarantined(file)`, `list()`; reason is structured (stage, surviving mutants summary, Sonar gate status, timestamp, attempt count)
- Before writing, read the installed `@future-agi/omega-memory` API/types (and Omega cookbook examples if available) — do not guess the API
- Tests using a temp directory/in-memory store

## Acceptance criteria
- [ ] Quarantined files remain quarantined after the process is recreated (reload test)
- [ ] `list()` returns entries usable by the report generator
- [ ] No use of any `@omega/*` package
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass

## Note
If the Omega memory API differs from what this task assumes, adapt and describe the deviation in the PR.
