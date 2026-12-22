# 03 — State layer: item ledger, effects journal, quarantine memory

- **Status:** in-progress
- **Depends on:** 02
- **Branch:** `task/03-state-layer`
- **Plan reference:** plan.md §5; CLAUDE.md §4.3, §4.4

## Goal
The durable pieces *outside* Omega's workflow checkpointer: side-effect idempotency, a report ledger, and the quarantine store.

## Deliverables
- `src/state/effectsJournal.ts`: append-only `runs/effects.jsonl`; `has(key)`, `record(key, meta)`, `runOnce(key, fn)`; keys `${itemId}:push:${branch}`, `${itemId}:pr-create:${branch}`, `${itemId}:pr-comment:${prNumber}`, `${itemId}:commit:${sha-or-stage}`; tolerates a truncated last line; logs `effect_already_applied`
- `src/state/itemLedger.ts`: `runs/items/<id>.json`, atomic write (`<path>.tmp.<pid>` + `renameSync`), validated load, corrupt file reported and ignored; legal stage transitions only (next stage, or `QUARANTINED`/`REFUSED`); stages include `SONAR_VERIFIED → MERGED`; `isTerminal(item)` is true for `MERGED`, `QUARANTINED`, `REFUSED`
- `src/state/quarantineMemory.ts`: wrapper on `@future-agi/omega-memory` with `quarantine(file, reason)`, `isQuarantined(file)`, `list()`; structured reason (stage, surviving mutants, gate status, attempts, timestamp). **Read the installed `@future-agi/omega-memory` types first**; describe any deviation in the PR
- Tests: crash between tmp write and rename; truncated journal line; duplicate effect skipped across a reload; quarantine survives re-creation

## Acceptance criteria
- [ ] No direct overwrite of a ledger path (tmp + rename proven by test)
- [ ] `runOnce` runs the side effect exactly once across two calls and across a reload from disk
- [ ] `list()` output is what the report generator needs
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
