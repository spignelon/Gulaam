# 06 — Tirion worker

- **Status:** todo
- **Depends on:** 02
- **Branch:** `task/06-tirion-worker`
- **Plan reference:** PLAN.md §4 (TestForge), §3; CLAUDE.md §4.1, §4.2

## Goal
A supervised, never-hanging wrapper around headless `tirion --prompt`.

## Deliverables
- `src/integrations/tirionWorker.ts`: spawns `tirion` with exactly the arguments in CLAUDE.md §4.2 (`--cd`, `--prompt`, `--prompt-permission-mode fail-on-ask`, `--format result-json`, `--timeout`) via `spawn` with an argument array; `stdin: 'ignore'`; env `GIT_TERMINAL_PROMPT=0`
- Parses stdout JSON (`final_text`, `outcome`, `session_id`, `usage`) with validation; captures stderr to the logger
- Exit code handling: `0` success; `75` retryable with backoff 30s → 60s → 120s (max 3 attempts); `143` and `1` are failed attempts; hard wall-clock kill slightly above `--timeout`
- `MIN_CALL_INTERVAL_MS` pacing between invocations
- Prompt builders: initial test-writing prompt (file, uncovered lines, PR diff) and retry prompt (concrete surviving mutants)
- Tests using a fake `tirion` executable (a small script on a temp `PATH`) covering success, 75-then-success, 75 exhausted, timeout, malformed JSON

## Acceptance criteria
- [ ] First verify the real flag names with `tirion --help`; if any differ from CLAUDE.md, fix in the code **and** update CLAUDE.md in this PR
- [ ] Backoff delays are injectable so tests don't sleep for real
- [ ] A hung child is killed and reported as a failed attempt
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass
