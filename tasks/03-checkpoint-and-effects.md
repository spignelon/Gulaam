# 03 — Checkpoint store & effects journal

- **Status:** todo
- **Depends on:** 02
- **Branch:** `task/03-checkpoint-and-effects`
- **Plan reference:** PLAN.md §4 (Crash-Safe State Machine); CLAUDE.md §4.3

## Goal
The persistence layer that makes the pull-the-plug contract possible.

## Deliverables
- `src/state/checkpointStore.ts`: save/load/list per-item checkpoints in `runs/checkpoints/`; **atomic** write (`<path>.tmp.<pid>` then `renameSync`); validates JSON on load; a corrupt or half-written file is reported and ignored, never thrown past the caller; stage-transition helper that rejects illegal jumps (only the next stage, or `QUARANTINED`); `shouldSkip(item)` true for `SONAR_VERIFIED` / `QUARANTINED`
- `src/state/effectsJournal.ts`: append-only `runs/effects.jsonl`; `has(key)` / `record(key, meta)`; keys follow `${itemId}:push:${branch}`, `${itemId}:pr-create:${branch}`, `${itemId}:pr-comment:${prNumber}`; tolerates a truncated last line from a crash; `runOnce(key, fn)` helper that logs `effect_already_applied` when skipped
- Tests: atomic write survives a simulated crash between tmp write and rename; illegal transitions rejected; duplicate effect skipped; truncated journal line handled

## Acceptance criteria
- [ ] No direct overwrite of a checkpoint path anywhere (grep `writeFileSync` usage proves tmp+rename)
- [ ] Re-loading after a simulated crash returns the last good state
- [ ] `runOnce` executes the side effect exactly once across two calls and across a reload from disk
- [ ] Coverage on both modules >= 80%
- [ ] `npm run typecheck && npm test` pass
