# 05 — Tirion worker

- **Status:** in-progress
- **Depends on:** 02
- **Branch:** `task/05-tirion-worker`
- **Plan reference:** plan.md §4; CLAUDE.md §4.1, §4.2

## Goal
A supervised wrapper around headless Tirion that cannot hang, overspend, or lie about what happened.

## Deliverables
- `src/integrations/tirionWorker.ts`: `spawn('tirion', args)` with exactly the flags in CLAUDE.md §4.2, including `--max-model-requests`, `--result-file runs/tirion/<itemId>-<attempt>.json`, optional `--build-provider-profile` / `--build-base-model`; `stdin: 'ignore'`; env `GIT_TERMINAL_PROMPT=0`; hard wall-clock kill above `--timeout`
- Result parsing and validation: `final_text`, `outcome`, `exit_classification`, `session_id`, `usage.session`; surface `session_id` so PRs can carry the `Tirion-session:` line
- Exit handling per CLAUDE.md §4.2 (`75` retry with 30/60/120 s backoff then defer; `143`/`1` failed attempt; `2`/`3` loud bug). Backoff delays injectable
- **Live quota reader** (`QUOTA_SOURCE=openrouter-key`): `GET https://openrouter.ai/api/v1/key` with the shift key, validate `data.free_model_daily_requests {used, limit, remaining}`, never log the key; read before every item **and after every Tirion call**, so mid-run changes are respected in both directions. Parse the reported `limit` as data, never compare it to a constant. Tests with a mocked `fetch` (including limits of 50 and 10,000, and the reset case where `remaining` jumps back) 
- `MIN_CALL_INTERVAL_MS` pacing (default 0, no assumed rate limit) and request accounting against the daily budget
- Prompt builders: initial prompt (file, uncovered lines, **open Sonar issues to fix**, house style) and retry prompt (concrete surviving mutants)
- Tests with a fake `tirion` executable on a temp `PATH`: success, 75-then-success, 75 exhausted, timeout, malformed JSON, `permission_fail`

## Acceptance criteria
- [ ] Run `tirion --help` and a real headless smoke test first; if any flag differs, fix code **and CLAUDE.md** in this PR
- [ ] A hung child is killed and reported as a failed attempt
- [ ] Request usage is accumulated and exposed to the budget guard
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
