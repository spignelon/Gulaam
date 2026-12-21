# 02 — Types, config & shift logger

- **Status:** todo
- **Depends on:** 01
- **Branch:** `task/02-types-config-logger`
- **Plan reference:** PLAN.md §5, §7; CLAUDE.md §4.5, §4.6

## Goal
The shared vocabulary of the system and the one logging path every other module will use.

## Deliverables
- `src/types.ts`: `Stage` (`QUEUED | BRANCH_READY | TESTS_WRITTEN | MUTATION_VERIFIED | PR_SYNCED | SONAR_VERIFIED | QUARANTINED`), `QueueItem`, `ShiftMetrics`, `MutantSummary`, `EffectRecord`
- `src/config.ts`: loads env, validates every variable in `.env.example` (types, ranges, required vs optional), returns a frozen typed object; clear error listing *all* problems at once; no secrets echoed
- `src/logging/shiftLogger.ts`: writes `2026-12-23T02:14:05+05:30 [STAGE] item=<id> <message>` to stdout and appends to `runs/night-shift.log`; ISO-8601 with local offset; creates `runs/` if missing; secrets (tokens in config) are redacted from messages
- Tests in `tests/` for config validation and logger format/redaction

## Acceptance criteria
- [ ] Missing/invalid env yields one aggregated, readable error
- [ ] Log line format matches CLAUDE.md §4.6 exactly (verified by test with a regex)
- [ ] No `console.log` in `src/` outside the logger
- [ ] Coverage on these modules >= 80%
- [ ] `npm run typecheck && npm test` pass

## Out of scope
Checkpoints, integrations, workflow.
