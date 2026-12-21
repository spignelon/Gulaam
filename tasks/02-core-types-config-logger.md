# 02 — Types, config, logger, manifest

- **Status:** in-progress
- **Depends on:** 01
- **Branch:** `task/02-core-types-config-logger`
- **Plan reference:** plan.md §4, §5; CLAUDE.md §4.1, §4.6

## Goal
Shared types, validated config with the quota-budget math, an append-only logger, and the run manifest.

## Deliverables
- `src/types.ts`: `Stage`, `QueueItem`, `ShiftMetrics`, `MutantSummary`, `EffectRecord`
- `src/config.ts`: loads and validates every variable in `.env.example` (plus CLI overrides), one aggregated error listing all problems, secrets never echoed. Includes the derived-budget logic from CLAUDE.md §4.1 (`plannedItems`, `TIRION_MAX_MODEL_REQUESTS=auto` clamp, `cost`, `affordableItems`) and new variables `QUOTA_SOURCE`, `DAILY_REQUEST_CAP` (optional), `QUOTA_RESET_AT_UTC`, `QUOTA_SAFETY`, `TIRION_CAP_MIN/MAX`, `MIN_ITEMS_TO_START`, `WARN_MIN_ITEMS`, `PR_BODY_LLM`, `MAX_ITEMS_PER_CYCLE=auto`, `MAX_PARALLEL_ITEMS`; no provider limit is hardcoded; `RUN_MODE` is `real | local`
- `src/logging/shiftLogger.ts`: stdout + append-only `runs/night-shift.log`, format `2026-12-23T02:14:05+05:30 [STAGE] item=<id> <message>`, local-offset ISO-8601, creates `runs/`, redacts secrets, heartbeat helper `[HEARTBEAT] cycle=N next=HH:MM budget=used/max`
- `src/logging/manifest.ts`: writes/updates `runs/shift-manifest.json` (start, end, pid, Node version, Gulaam git SHA, redacted config, restart count) and on shift end the SHA-256 of the log. It must never rewrite log content
- Unit tests for all of it

## Acceptance criteria
- [ ] Bad env → one readable error listing every problem
- [ ] Log line regex test matches CLAUDE.md §4.6; there is no code path that truncates or edits the log
- [ ] Budget logic tested with hand-computed cases across **very different** `remaining` values (e.g. 40, 50, 1,000, 10,000, 1,000,000), explicit vs `auto` caps, and a user ceiling that is smaller or larger than the live value. `remaining` is injected (the live read is in T05). `grep` finds no literal 50/1000 provider limits in `src/`
- [ ] No `console.log` in `src/` outside the logger
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass; Sonar gate green
