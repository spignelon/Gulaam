# Build log

How Tirion built Gulaam: one section per task, with each Tirion round (session, requests), the review feedback it got, and every SonarQube Cloud finding it fixed on the same PR.

**Models.** T01 and the first rounds of T02 ran Tirion on `nvidia/nemotron-3.5-super-vl:free` (OpenRouter free tier, 50 requests a day). When that daily quota ran out, development moved to `claude-sonnet-5-5` on a personal Claude plan (2026-12-22 ~11:00 IST). The overnight shift also ran on `claude-sonnet-5-5` through the personal Claude plan (corrected 2026-12-23: this line used to say "a model key the team owns", which was wrong).

## T00 — Tools and target

- Tirion 0.6.0.998 and Omega 1.9.0 installed from their official sources; Node 22.22.2.
- Target: fork `PushpenderIndia/gulaam-target` of `Comfy-Org/comfy-typescript-sdk` (MIT). Its line coverage is already high, so the gap criterion is **branch < 95 % or lines < 100 %**: 14 non-generated files qualify. Generated code is excluded (`src/low/generated/**`, `src/low/version.ts`).
- Stryker 10.2.0 + vitest runner added to the fork (pnpm). First run on `src/sdk/events.ts`: 71 mutants, kill-rate 80.28 %, 1 m 18 s.

## T01 — Scaffold + CI + Sonar ([#1](https://github.com/spignelon/Gulaam/pull/1))

- Tirion session `sess_9ea6897f429e3342`, 4 rounds, 20 requests.
- r1–r3 ended `permission_fail` on network or `.env*` writes, which Tirion's safety floor refuses; the CI action SHAs were looked up and given in the brief, and `.env.example` and `npm install` were done by hand.
- Review: `TS5097` (`.ts` import extension in a test) → r4 fixed it. CI and the SonarCloud gate green on the PR and on `main`.

## T02 — Types, config, logger, manifest ([#2](https://github.com/spignelon/Gulaam/pull/2))

- Tirion session `sess_82982811291e85f5`.
- r1 (18 requests): 20/20 tests, 88 % coverage.
- Review sent back: unlimited spend when the quota read returned NaN, a duplicate config error, cognitive complexity > 12 in two functions, a corrupt manifest silently swallowed, and low manifest branch coverage.
- r2 (9 requests, the free day's last): fixes 1–4; ended `incomplete / step_limit`. r3 (`claude-sonnet-5-5`): manifest tests. 28/28 tests, 98.1 % lines. Sonar: 0 new issues, 95.2 % new coverage.

## T03 — State layer ([#3](https://github.com/spignelon/Gulaam/pull/3))

- Tirion session `sess_8274a3b683ce1c81`.
- r1 (13 requests): effects journal (append-only, tolerant of a truncated last line), ledger, and quarantine memory on omega-memory `FileMemoryStore`. 69/69 tests, src/state 97.2 %.
- Review: state warnings were logged under the `QUEUED` stage, which would mislead a reader of the night log → r2 (17 requests) added a `STATE` stage. Sonar: 0 new issues, 96.2 % new coverage.

## T04 — Sonar & GitHub clients ([#4](https://github.com/spignelon/Gulaam/pull/4))

- Tirion session `sess_52e65820f85fff6c`.
- r1 (13 requests): SonarQube Cloud client, `@sonar/scan` runner, GitHub client with the fork guard, git operations, Scout. 183/183 tests.
- Review: `commit` was not journalled; clean-tree recovery could `reset --hard` the wrong repository → r2 (19 requests) journalled commits and added `RecoveryRefusedError` guards.
- **Sonar on PR #4:** 2 new issues (regex backtracking in `slugify`) → r3 (3 requests) replaced them with an index scan and a 10,000-dash test. Fixed in a follow-up commit on the PR; 0 new issues, 98.4 % new coverage.

## T05 — Tirion worker ([#5](https://github.com/spignelon/Gulaam/pull/5))

- Tirion session `sess_dc04f8b213e00ad2`.
- r1 (7 requests): `spawn('tirion', args)` with the exact verified flags, wall-clock kill, result-file validation, exit-code policy (75 → back off 30/60/120 s then defer), live quota reader. 249/249 tests.
- Real smoke test against the Tirion binary: `success`, 2 requests, 5 s.
- **Sonar on PR #5:** 1 new issue (regex backtracking in a trailing-slash strip) → r2 (3 requests) linear version + long-input test. Fixed on the PR.

## T06 — Mutation runner ([#6](https://github.com/spignelon/Gulaam/pull/6))

- Tirion session `sess_8be3377fa4b73e38`.
- r1 (16 requests): Stryker runner, report parser, kill-rate, surviving-mutant text for the retry prompt. 325/325 tests.
- Real run on the fork's `src/sdk/events.ts`: 71 mutants, kill-rate 89.06 %, 79.5 s; survivors on lines 78, 90, 99, 101 and 109.
- **Sonar on PR #6: Quality Gate FAILED** (Reliability C: `.map(describeSurvivor)` passed the array index implicitly) → r2 (11 requests) explicit wrapper + test; Tirion checked `src/` for the same pattern. Fixed on the PR.

## T07 — Omega shift workflow ([#7](https://github.com/spignelon/Gulaam/pull/7))

- Tirion session `sess_209eb81c7f69575d`.
- r1 (58 requests, 19 m): four roles (Scout, TestForge, MutationJudge, Gatekeeper) owning `toolStep`s in one `defineWorkflow` graph; the only LLM call is Gatekeeper's `agentStep` for the PR body, with a template fallback. File checkpointer under `runs/omega/`, durability sync. 375/375 tests.
- Merge guarded twice: Gatekeeper marks the item `REFUSED`, and `markReadyAndMerge` throws unless the gate is OK with 0 new issues.

## T09 — Morning report ([#8](https://github.com/spignelon/Gulaam/pull/8))

- Tirion session `sess_0b6d85d0d363918a`.
- r1 (32 requests): self-contained HTML + Markdown report from saved state. 403/403 tests.
- **Sonar on PR #8: Quality Gate FAILED** (Reliability D: `.sort()` without a compare function) → r2 (4 requests) `localeCompare` + ordering test. 0 new issues, 97.0 % new coverage.

## T08 — CLI, shift loop, preflight, demo ([#9](https://github.com/spignelon/Gulaam/pull/9))

- Tirion session `sess_7d397917122276bd`, 4 rounds.
- r1–r2: CLI, shift loop, preflight, quota, demo fixture, report wiring.
- First real `npm run demo`: every Tirion call ended `permission_fail` because the demo copy's `node_modules` was a symlink, so Vite wrote outside Tirion's workspace → r3 installs dependencies inside the copy.
- Second real demo: 5 files, every Tirion round `success`, kill-rates 100 / 97.33 / 95.83 / 94.29 / 90.57 %.
- r4 (10 requests): the report showed local-only results as "unfinished" → their own "kept local" outcome. 628/628 tests. Sonar: 0 new issues, 98.0 % new coverage.

## Fix — Stryker timeout no longer spends the Tirion retry ([#10](https://github.com/spignelon/Gulaam/pull/10))

- Found by a real run on the fork (`src/sdk/models.ts`, 1,003 mutants): Stryker hit its time limit and MutationJudge spent the one Tirion retry with 0 surviving mutants.
- Tirion session `sess_96cf73351d183a22`. r1 ended `incomplete` on two flaky spawn tests (flaky on the baseline too) → r2 (5 requests): explicit timeouts, and deferrals log their real reason. 637/637 tests twice. Sonar: 0 new issues, 100 % new coverage.

## Fix — durable Omega tool journal ([#11](https://github.com/spignelon/Gulaam/pull/11))

- Found by the same run: after `kill -9` and a restart, Omega warned `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`.
- Tirion session `sess_ac3e1f13d5ac7e7a`, r2 (9 requests): `FileOmegaDurableTaskJournalStore` at `runs/omega/tool-journal.json`, every tool step annotated (idempotent, or read-only for `gatekeeper_brief`), crash tests at three stages. 644/644 tests. Sonar: 0 new issues, 100 % new coverage.
- Re-run on the fork after the merge, with `kill -9` during Stryker: resumed from the Omega checkpoint at `verify`, no journal warning, every side effect recorded once, kill-rate 82.43 % (821 of 1,003).

## Docs — README provenance and full tools list ([#14](https://github.com/spignelon/Gulaam/pull/14))

- Tirion session `sess_3037963ddd7d2028`, r1 (README only).
- **Tools:** the README now lists every tool used and Claude Code's supervisor role.
- **Provenance section:**
  - The plan was personal from the start, and the old "employer Team plan" wording in PR #1–#12 commits was wrong.
  - What the 2026-12-22 force-push removed; source, tests and config are identical across it.
  - History will not be rewritten again.
- Sonar: gate OK.

## Fix — crash-resume hardening ([#15](https://github.com/spignelon/Gulaam/pull/15))

- **Found by** a mock-judge code review:
  - orphaned Tirion or Stryker processes after `kill -9`;
  - resumed steps running on another item's branch;
  - unfinished items not picked first after a restart;
  - target scans counting new test files as uncovered source;
  - `scripts/pull-the-plug.sh` missing.
- **Tirion session `sess_b23f3b2ae3745e0b`, 4 rounds:**
  - r1–r3 stopped on Tirion's own permission guards (`.env*` access, then a destructive shell command) and were re-briefed rather than given more permissions.
  - r4 completed all five fixes. Its tests exposed a real bug: the follow-up SIGKILL was skipped when no callback was passed.
  - 705/705 tests, 98.6 % coverage.
- README update: Tirion session `sess_a96e662e0c1141bf`.
- **Sonar on PR #15:** gate OK, but 1 new MAJOR issue (`orphanReaper.ts:22`, Promise rejected with a non-Error). Fixed by Tirion session `sess_36d67a33c5eb3a33` in a follow-up commit, with a test. Re-analysis: 0 open issues, 707/707 tests.
- **Not done yet:**
  - `scripts/pull-the-plug.sh` has not been run end to end;
  - `.env.example` does not list the three new Sonar settings (blocked by Tirion's `.env*` guard).

## Chore — `.env.example` Sonar settings ([#17](https://github.com/spignelon/Gulaam/pull/17))

- Maintainer edit; Tirion's guard blocks edits to `.env*` files.
- Documents the three Sonar test-classification settings from #15.
- Sets the example `TARGET_EXCLUDE_GLOBS` to `src/low/generated/**`, with no duplicate key.

## Omega depth ([#18](https://github.com/spignelon/Gulaam/pull/18))

- **Found by** the mock-judge review:
  - role agents had `tools: []`;
  - `omega-sdk` was unused;
  - the resume mechanism was undocumented;
  - the `/testing` budget import was unexplained.
- **Tirion session `sess_55191f66a09c8674`, r1 (52 steps).**
- **Changes:**
  - Roles own their tool definitions, with `deniedTools` so no model can call them.
  - `createOmega`, `agent` and `tool` come from omega-sdk.
  - SDK tracing writes to `runs/omega/traces.jsonl` and feeds a report section.
  - Resume is contained in `omegaResume.ts`, with a guard test on the exported key.
  - The budget import is documented.
- 738/738 tests. Sonar: gate OK, 0 new issues.

## Report and reliability ([#19](https://github.com/spignelon/Gulaam/pull/19))

- **Tirion session `sess_26c099c207fa49b6`, r1 (53 steps).**
- **Changes:**
  - Coverage readings go to `runs/coverage.jsonl`: Sonar in real mode, Vitest in local mode. The report shows the delta.
  - SIGINT and SIGTERM terminate the recorded child process groups.
  - A new test reaps real processes.
- After #18 merged, conflicts in the report and runtime files were resolved by Tirion session `sess_380f07b65b1c7679`, keeping both features.
- 832/832 tests, `tsc` clean. Sonar: gate OK, 0 new issues.

## Scanner working directory ([#21](https://github.com/spignelon/Gulaam/pull/21))

- **Found by** the first real-mode start: the scanner left `.scannerwork/` in the target, so preflight refused the next start (the refused lines are still in the shift log).
- **Tirion session `sess_8d773566d21bed3e`.** The scanner now works in `runs/scannerwork`, and preflight treats a leftover untracked `.scannerwork/` as clean (logged, never deleted).
- 838/838 tests. Sonar: gate OK, 0 new issues.

## Evidence ([#22](https://github.com/spignelon/Gulaam/pull/22), [#23](https://github.com/spignelon/Gulaam/pull/23))

- #22: `scripts/pull-the-plug.sh` passed (kill -9 during mutation; resumed from the Omega checkpoint; no finished step repeated; every effect key once; no orphans), and the first real `start:once` merged fork PR #1 through the Sonar gate.
- #23: the real overnight shift, 2026-12-22 20:04:19 → 2026-12-23 02:34:19 +05:30 (6 h 30 m, 13 cycles, 0 restarts), copied unedited:
  - 10 fork PRs (#2–#6, #8–#12) merged after a gate OK with 0 new issues (corrected 2026-12-23: this line used to say 11, which counted fork #1, merged at 19:55 before the shift started);
  - 1 refused (fork #7, `src/sdk/events.ts`: the scanner exited with code 1; its error text was not captured);
  - 1 quarantined (`src/sdk/assets.ts`: Tirion `exit_1:incomplete`);
  - fork coverage 94.8% → 97.5% on SonarQube Cloud.

## Corrections after a mock-judge review (2026-12-23)

- README corrected by Tirion, session `sess_0333264a4e1ecf04`: the shift's own totals (10 merged, not 11), what went wrong that night, the model the shift used, and the false claim that TestForge fixes Sonar issues.
- The generated Morning Report and all logs under `runs/` are left unedited. Known bug, not fixed yet: the report counts items carried over from an earlier run in the same `runs/` folder.

## Safe stop and verified-head merge ([#26](https://github.com/spignelon/Gulaam/pull/26), 2026-12-23)

- **Found by** a second mock-judge review.
- **Tirion session `sess_197ddaa1bd8b2447`, r1 (59 tool calls).**
- **Changes:** a graceful stop is an interruption, never a result; the merge is pinned to the verified commit (`--match-head-commit`) and an old remote branch is no longer trusted; model-written PR descriptions that claim a Sonar result or a fixed issue are replaced by the template; the demo starts without an OpenRouter key.
- 897/897 tests. Sonar: gate OK, 0 new issues, 98.9 % new coverage. Real runs of the branch in demo mode: `pull-the-plug.sh` and a Ctrl-C during a Tirion round, both followed by a clean resume.
- Found afterwards: assertion (b) of `pull-the-plug.sh` compared whole log lines, so it could not detect a repeated step. The logs of the runs show no repeat; the check itself is fixed separately.

## Judge guide and baseline (2026-12-23)

- README by Tirion, session `sess_29c35e6f620811c6`: pull-the-plug guide, softer "mutation-tested" wording, more of what went wrong, fork PR #7 merged by hand.
- [BASELINE.md](BASELINE.md): mutation counts before Gulaam, measured after the shift by the supervisor (Claude Code), who also wrote the page.

## README overhaul (2026-12-23)

- README restructured by the supervisor (Claude Code), not by Tirion: problem statement, solution, screenshots from the demo video, hackathon checklist and run steps.
- Longer sections moved to `docs/ARCHITECTURE.md`, `docs/NIGHT_RESULTS.md` and `docs/PROVENANCE.md`, with links adjusted.
- No change to `src/`, `tests/` or `runs/`.
