# Before and after: what Gulaam's tests added

**Measured on 2026-12-23, after the shift**, to answer a question the shift itself does not: how good were the tests before Gulaam touched them?

- **Before:** the fork at `e639437`, the last commit before Gulaam's first PR. One Stryker run per file, with the same Stryker config (concurrency 4), versions and machine as the shift.
- **After:** the counts Gulaam logged when it checked each file (`runs/night-shift-2026-12-22/night-shift.log`, and `runs/start-once-2026-12-22/night-shift.log` for `models.ts`).
- No source file differs between the two; Gulaam's PRs changed test files only.

| File | Killed before | Killed after | Kill-rate before | Kill-rate after | Of all mutants, before | after |
|---|---|---|---|---|---|---|
| `src/sdk/modelRoutes.ts` | 102 | 123 | 82.26% | 95.35% | 79.07% | 95.35% |
| `src/low/transport.ts` | 337 | 390 | 80.24% | 90.07% | 77.83% | 90.07% |
| `src/low/dispatcher.ts` | 46 | 51 | 88.46% | 98.08% | 88.46% | 98.08% |
| `src/sdk/events.ts` (2) | 57 | 70 | 89.06% | 98.59% | 80.28% | 98.59% |
| `src/sdk/models.ts` (1) | 708 | 817 | 73.98% | 82.69% | 70.59% | 81.46% |
| `src/low/errors.ts` | 136 | 152 | 79.53% | 87.86% | 78.61% | 87.86% |
| `src/sdk/credentials.ts` | 91 | 101 | 89.22% | 97.12% | 87.50% | 97.12% |
| `src/sdk/realtime.ts` | 497 | 590 | 71.00% | 78.46% | 66.00% | 78.25% |
| `src/sdk/jobs.ts` | 183 | 197 | 82.06% | 88.34% | 82.06% | 88.34% |
| `src/sdk/modelRequests.ts` | 896 | 935 | 76.84% | 79.17% | 75.55% | 78.84% |
| `src/sdk/client.ts` | 156 | 165 | 83.87% | 85.49% | 80.41% | 85.05% |
| `src/sdk/exceptions.ts` | 128 | 130 | 88.28% | 87.84% | 86.49% | 87.84% |

(1) Fork PR #1, merged at 19:55, before the shift started. (2) Fork PR #7, refused during the shift and merged by hand the next morning.

**The ten files merged during the shift: 2,572 mutants killed before, 2,834 after (+262).** All twelve files: 3,337 before, 3,721 after (+384).

## How to read this

- **The kill-rate** is Gulaam's formula, `killed / (killed + survived + timeout)`. It leaves out mutants no test reaches. "Of all mutants" counts those too.
- **Every file already cleared the 70% bar before Gulaam** (lowest: `realtime.ts`, 71.00%). The bar is an absolute floor on the whole suite. It does not prove that the new tests helped; this table does.
- **`exceptions.ts` went down slightly on the kill-rate** although two more mutants are killed: its new tests reach code that was left out of the formula before.
- **`modelRequests.ts` was measured twice before**, because the first run overlapped another Stryker run on the same machine. Both runs killed 896 mutants. The split between survived and timed out differed (255 and 15, then 237 and 33); the table uses the second run.
- Each "after" was measured during the shift, so it can include help from tests Gulaam had merged earlier that night.
- `assets.ts` is not listed: it was quarantined and never mutation-tested.

## Repeat it

```bash
git checkout e639437
npx stryker run -m src/sdk/events.ts --reporters json   # then the other files, one at a time
```
