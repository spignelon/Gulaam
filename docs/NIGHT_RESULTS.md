# The real night: results and corrections

[Back to the README](../README.md)

Shift 2026-12-22 20:04 to 2026-12-23 02:34 IST:

| Measure | Result |
|---|---|
| Files worked | 12 |
| PRs opened | 11 |
| Merged | 10 (fork #2-#6, #8-#12) |
| Refused | 1 (#7, `src/sdk/events.ts`; merged by hand the next morning, see below) |
| Quarantined | 1 (`src/sdk/assets.ts`) |
| Tirion calls | 13 |
| Mean kill-rate | 89.67% over 11 scored files |
| SonarQube coverage | 94.8% -> 97.5% |

**Correction (2026-12-23):** the generated Morning Report says 13 files, 12 PRs opened, 11 merged, 14 Tirion calls and a mean of 89.09%. It also counted `src/sdk/models.ts` (fork PR #1), which was carried over in saved state from the single-item run that merged at 19:55, before the shift started. The original report and logs are left unedited.

## What went wrong

- The one refusal was a SonarScanner crash (exit code 1; its error text was not captured), not a Quality Gate rejection. Gulaam refuses when there is no verdict.
- The one quarantine was a Tirion run that ended `incomplete`; those tests were never mutation-tested. Tirion's saved result for `src/sdk/assets.ts` reports 78 of 78 tests passing, but the run ended `incomplete`, so Gulaam discarded the tests. That was probably wasted good work. No file fell below the 70% bar, so the retry with surviving mutants was not exercised that night. The only retry followed two failing tests in the Vitest run. Those two tests were in `src/sdk/jobs.test.ts`, not in the file being worked on; Gulaam does not re-run Vitest to rule out a flaky test.
- Gulaam merged a load-sensitive test (fork PR #6, a very long run of trailing slashes). 27 minutes later it timed out at 5 s in Stryker's initial test run and deferred `src/sdk/events.ts` to the next cycle. The next cycle started the item's workflow again from the beginning, and the effects journal kept the finished Tirion rounds and commits from being repeated.
- Fork PR #6's model-written description says a targeted issue was resolved. It was not: `typescript:S8786` in `src/sdk/client.ts` is still open.
- The model-written descriptions of fork PRs #1, #2, #9 and #10 state a SonarQube result (for example "gate approved") although they were written before the scan ran. All four passed the gate afterwards. Since [#26](https://github.com/spignelon/Gulaam/pull/26) such text is rejected and replaced by the template.
- The shift's PRs change tests only, so Stryker is the real quality check and the Sonar gate is the merge lock.

## After the shift

On 2026-12-23 fork PR #7 was re-scanned by hand on the same commit (gate OK, 0 new issues) and merged by hand, with a comment on the PR. It is not counted in the shift's results. [PR #26](https://github.com/spignelon/Gulaam/pull/26) fixed four defects found in review: Ctrl-C lost the file being worked on, an old remote branch could be merged unverified, PR descriptions could claim Sonar results, and the demo needed an OpenRouter key.
