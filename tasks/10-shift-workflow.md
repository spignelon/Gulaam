# 10 — Omega shift workflow

- **Status:** todo
- **Depends on:** 03, 04, 05, 06, 07, 08, 09
- **Branch:** `task/10-shift-workflow`
- **Plan reference:** PLAN.md §4; CLAUDE.md §4.1, §4.3, §4.4, §6 step 5

## Goal
The four-agent pipeline (Scout → TestForge → MutationJudge → Gatekeeper) as a crash-safe Omega workflow.

## Deliverables
- `src/workflow/shiftWorkflow.ts` using `defineWorkflow` + `AgentWorkflowRunner`, following Omega cookbook recipes `39-crash-safe-workflow`, `46-planner-solver-verifier-team`, `52-supervise-cli-subagents`. Read the installed packages and cookbook first; do not guess APIs
- Scout, git ops, tests, Stryker, mutant parsing, report rendering: deterministic `toolStep`s (no LLM)
- LLM only for Tirion invocations and short PR-review/morning narrative `agentStep`s, each with a template fallback when the budget or rate limit is hit
- Per-item stage machine exactly as in CLAUDE.md §4.3; resume from the next unfinished stage; skip `SONAR_VERIFIED`/`QUARANTINED` with the log line `skipped (checkpoint)`
- Mutation failure: at most 1 retry with surviving mutants fed back; then revert, quarantine, continue with the next item
- Clean-tree check before every new item
- Integration test with fakes for Tirion, Stryker, Sonar and GitHub: happy path, retry path, quarantine path, and a crash-at-each-stage resume test asserting zero repeated side effects

## Acceptance criteria
- [ ] Killing the workflow at every stage boundary (simulated in tests) and restarting yields the same final state with no duplicate effects
- [ ] Quarantined items are skipped in later cycles
- [ ] Cognitive complexity per function <= 12 (decompose helpers)
- [ ] Every lifecycle event goes through the shift logger
- [ ] `npm run typecheck && npm test` pass
