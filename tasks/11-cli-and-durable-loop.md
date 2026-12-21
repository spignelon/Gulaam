# 11 — CLI entry & durable overnight loop

- **Status:** todo
- **Depends on:** 10
- **Branch:** `task/11-cli-and-durable-loop`
- **Plan reference:** PLAN.md §6 Phase 3, §6 Phase 5; CLAUDE.md §3

## Goal
`npm run start` runs unattended for hours; `npm run start:once` is a fast smoke test.

## Deliverables
- `src/index.ts`: commands `start`, `once`, `report`, `status`; flags `--hours`, `--cycle-minutes`, `--dry-run`
- Durable loop modeled on Omega cookbook `41-nightly-scheduled-agent`: cycle every `CYCLE_INTERVAL_MINUTES`, process up to `MAX_ITEMS_PER_CYCLE`, stop after `SHIFT_DURATION_HOURS`, regenerate the morning report after every cycle and at the end
- Graceful `SIGTERM`/`SIGINT` (checkpoint then exit); `SIGKILL` safety comes from T03
- On startup: load checkpoints, log restart detection, count steps skipped via checkpoint (feeds the report)
- Never prompts for input; unhandled rejection logs and exits non-zero, no silent swallow
- `status` prints current cycle, item stages, and next cycle time

## Acceptance criteria
- [ ] `npm run start:once` with `DRY_RUN=true` completes one item against fakes/target without any external write
- [ ] Shift end is time-based and tested with an injected clock
- [ ] The process never waits on stdin (verified by running with `< /dev/null`)
- [ ] `npm run typecheck && npm test` pass
