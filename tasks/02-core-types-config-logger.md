# 02 — Types, config, logger, manifest

- **Status:** todo
- **Depends on:** 01
- **Branch:** `task/02-core-types-config-logger`
- **Plan reference:** plan.md §4, §5; CLAUDE.md §4.1, §4.6

## Goal
Shared types, validated config with the quota-budget math, an append-only logger, and the run manifest.

## Deliverables
- `src/types.ts`: `Stage`, `QueueItem`, `ShiftMetrics`, `MutantSummary`, `EffectRecord`
- `src/config.ts`: loads and validates every variable in `.env.example` (plus CLI overrides), one aggregated error listing all problems, secrets never echoed. Includes `maxItems = floor(DAILY_REQUEST_CAP × 0.8 / (2 × TIRION_MAX_MODEL_REQUESTS + 2))`; `RUN_MODE` is `real | local`
- `src/logging/shiftLogger.ts`: stdout + append-only `runs/night-shift.log`, format `2026-12-23T02:14:05+05:30 [STAGE] item=<id> <message>`, local-offset ISO-8601, creates `runs/`, redacts secrets, heartbeat helper `[HEARTBEAT] cycle=N next=HH:MM budget=used/max`
- `src/logging/manifest.ts`: writes/updates `runs/shift-manifest.json` (start, end, pid, Node version, Gulaam git SHA, redacted config, restart count) and on shift end the SHA-256 of the log. It must never rewrite log content
- Unit tests for all of it

## Acceptance criteria
- [ ] Bad env → one readable error listing every problem
- [ ] Log line regex test matches CLAUDE.md §4.6; there is no code path that truncates or edits the log
- [ ] Budget formula tested (e.g. cap 1000, max requests 40 → 9)
- [ ] No `console.log` in `src/` outside the logger
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass; Sonar gate green
