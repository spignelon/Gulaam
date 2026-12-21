# 07 — Mutation runner

- **Status:** todo
- **Depends on:** 02
- **Branch:** `task/07-mutation-runner`
- **Plan reference:** PLAN.md §4 (Mutation Judge); CLAUDE.md §4.4

## Goal
The judge that decides whether AI-written tests actually catch bugs.

## Deliverables
- `src/integrations/mutationRunner.ts`: run `npx vitest run` in the target (fast fail), then file-scoped `npx stryker run -m "<relativeFile>" --reporters json`; both with timeouts, argument arrays, no shell
- Parser for the Stryker JSON report → `MutantSummary` with `killed`, `survived`, `timeout`, `noCoverage`, kill-rate = killed / (killed + survived + timeout), and the top N surviving mutants (file, line, mutator, original vs mutated snippet)
- Verdict function: pass if tests green and kill-rate >= `MIN_MUTATION_SCORE`
- Fixture Stryker reports in `tests/fixtures/` and `tests/mutationParser.test.ts` (including zero-mutant and malformed-report cases)

## Acceptance criteria
- [ ] Kill-rate math is covered by tests with hand-computed expectations, including division-by-zero
- [ ] Malformed or missing report returns a typed failure, not an exception
- [ ] Surviving mutants are formatted ready to paste into the Tirion retry prompt
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass

## Verification (needs T00)
Once the target exists, run once manually against one real file and paste the summary in the PR.
