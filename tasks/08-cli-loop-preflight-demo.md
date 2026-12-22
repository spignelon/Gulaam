# 08 — CLI, durable loop, preflight, demo mode

- **Status:** in-progress
- **Depends on:** 07
- **Branch:** `task/08-cli-loop-preflight-demo`
- **Plan reference:** plan.md §3, §4, §5; AGENTS.md §3, §4.1, §4.6

## Goal
`npm run start` runs for hours unattended; `npm run preflight` stops a doomed shift before it starts; `npm run demo` lets a judge reproduce the pull-the-plug test with nothing but our repo.

## Deliverables
- `src/index.ts`: commands `start`, `once`, `report`, `preflight`, `demo`; flags `--hours`, `--cycle-minutes`
- `src/workflow/loop.ts`, modeled on cookbook `41-nightly-scheduled-agent`: a cycle every `CYCLE_INTERVAL_MINUTES`, up to `MAX_ITEMS_PER_CYCLE`, stop at `SHIFT_DURATION_HOURS`, **heartbeat line every `HEARTBEAT_MINUTES`**, stop *starting* items when the request budget is spent, log `[QUOTA]` lines, **wait for `QUOTA_RESET_AT_UTC` when the shift clock allows**, and keep the loop, heartbeats and report alive, regenerate the report after each cycle and at the end, write the manifest (restart count, final log hash)
- Graceful `SIGTERM`/`SIGINT`; `SIGKILL` safety comes from the workflow checkpointer and effects journal
- `src/preflight.ts`: checks Node version, `tirion --version` and `tirion auth status`, Omega packages, `gh auth status`, Sonar token, target repo clean and reachable, and that the budget math (live quota) yields `affordableItems >= MIN_ITEMS_TO_START` (default 1; warn below `WARN_MIN_ITEMS`, default 6; both configurable). Prints a clear pass/fail list; nonzero exit on fail
- `fixtures/demo-target/`: a tiny TS + Vitest package (+ Stryker config) with 4–6 deliberately under-tested modules. `npm run demo` runs the **real** pipeline (real Tirion, Vitest, Stryker) in `RUN_MODE=local`. Label it clearly in the README as a reproducibility aid, not the 6-hour run
- Never reads stdin; unhandled rejections log and exit non-zero

## Acceptance criteria
- [ ] `npm run start:once` completes one item against the demo target
- [ ] Shift end is time-based (injected clock in tests); heartbeat cadence tested
- [ ] `npm run preflight` fails clearly when a tool is missing or fewer than `MIN_ITEMS_TO_START` items are affordable, and **warns** (does not fail) below `WARN_MIN_ITEMS`, saying the run still meets the 6-hour rule but will do fewer items
- [ ] Runs fine with `< /dev/null`
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
