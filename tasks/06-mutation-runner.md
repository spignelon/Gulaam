# 06 — Mutation runner

- **Status:** in-progress
- **Depends on:** 02
- **Branch:** `task/06-mutation-runner`
- **Plan reference:** plan.md §5 (MutationJudge); CLAUDE.md §4.4

## Goal
The judge that decides whether AI-written tests actually catch bugs.

## Deliverables
- `src/integrations/mutationRunner.ts`: `npx vitest run` in the target (fast fail), then `npx stryker run -m "<relativeFile>" --reporters json`; timeouts, argument arrays, no shell
- Stryker JSON parser → `MutantSummary` (`killed`, `survived`, `timeout`, `noCoverage`, kill-rate = killed / (killed + survived + timeout)), plus the top N surviving mutants (file, line, mutator, original vs mutated) formatted for the Tirion retry prompt
- Verdict: pass iff tests green and kill-rate >= `MIN_MUTATION_SCORE`
- Fixtures in `tests/fixtures/` (zero mutants, all killed, all survived, malformed, missing report) and `tests/mutationParser.test.ts`

## Acceptance criteria
- [ ] Kill-rate math has hand-computed expectations, including division by zero
- [ ] A malformed/missing report returns a typed failure, never throws
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
- [ ] Once T00 is done, run it once on one real target file and paste the summary in the PR
