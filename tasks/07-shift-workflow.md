# 07 — Omega shift workflow

- **Status:** in-progress
- **Depends on:** 03, 04, 05, 06
- **Branch:** `task/07-shift-workflow`
- **Plan reference:** plan.md §4, §5; CLAUDE.md §4.1, §4.3, §4.4

## Goal
Scout → TestForge → MutationJudge → Gatekeeper as four named roles in a crash-safe Omega workflow. This is the 25-point Omega criterion and the 20-point synergy criterion.

## Deliverables
- `src/integrations/models.ts`: Omega model provider for the PR-body step, `withCallBudget` (from `@future-agi/omega-core/testing`) wrapped **before** `createRetryingModelProvider`; typed budget-exceeded error → deterministic template fallback
- `src/workflow/shiftWorkflow.ts`: `defineWorkflow` + `AgentWorkflowRunner` with `createWorkflowCheckpointer({ store: FileWorkflowRunStore, durability: "sync" })` under `runs/omega/`, one thread per item. **Read the installed `.d.ts` files and cookbook recipes 39, 46, 52 first**; no guessed APIs
- Four **distinct named roles** (Scout, TestForge, MutationJudge, Gatekeeper), each a separate Omega agent/worker or workflow node with a declared role, structured like cookbook 46 (planner/solver/verifier). Supervise Tirion as a CLI worker using the pattern in recipe 52 / `how-to/multi-agent/supervise-cli-coding-agents.md` if the API fits (otherwise say why not in the PR). Every handoff is logged (`[SCOUT] → [TESTFORGE] item=…`) so a judge can see who passed what to whom. Do not add LLM calls just to look agentic (quota)
- Scout also pulls Sonar issues for the file; TestForge's prompt asks Tirion to fix them too; Gatekeeper runs the Sonar scan itself (T04's scan runner), waits for the analysis, then requires gate `OK` **and** zero new issues. **Only then** it merges the PR into the fork's `main` (stage `MERGED`) and re-scans `main`; otherwise stage `REFUSED` (PR stays draft, labelled `needs-human`). Nothing merges before Sonar passes it
- Mutation failure: one retry with surviving mutants, then revert, quarantine, continue
- Every code change originates from a Tirion call (no hand-written code paths that edit the target)
- Resume rules and `skipped (checkpoint)` log line exactly as CLAUDE.md §4.3
- Integration test with fakes (Tirion, Stryker, Sonar, GitHub): happy path, retry path, quarantine path, and a **crash injected at every stage boundary then resumed**, asserting identical final state and zero duplicate effects

## Acceptance criteria
- [ ] Crash-at-every-stage test passes; no repeated Tirion call or commit after resume
- [ ] Quarantined files are skipped in later cycles; a failed Sonar gate never leads to a merge (test with a fake gate returning ERROR)
- [ ] Every function cognitive complexity <= 12
- [ ] All events go through the shift logger
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
