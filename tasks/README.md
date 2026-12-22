# Gulaam — Task Board (v2)

Each file here is one unit of work from `plan.md` and `AGENTS.md`.
**One task = one branch = one PR = one merge.** Deadline: **Dec 23, 2026, 11:59 PM IST**. See `plan.md` §7 for the clock.

## Who does the work

**Tirion builds.** The hackathon requires Tirion to be the main tool, so Tirion writes all of Gulaam's code. Each diff is reviewed, the checks are re-run, and concrete failures go back to Tirion (max 3 rounds) before the PR, CI/Sonar gate and merge. Tasks marked **human** are left to the user.

## Workflow

1. Pick the lowest-numbered `todo` task whose dependencies are `done`. Do the agent parts; ask the user for **human** parts and continue with what is possible.
2. Read `AGENTS.md`, `plan.md` and the task file completely.
3. `git switch main && git pull && git switch -c task/<NN>-<slug>`. First commit sets `Status: in-progress`.
4. Implement only the **Deliverables**. Extra ideas go in the PR description.
5. Verify every Omega/Tirion API against installed types and `--help`; never guess.
6. Run `npm run typecheck && npm test` (after T01). Every acceptance box must be genuinely true.
7. Set `Status: done`, tick the boxes, append a line to the Log below.
8. Open the PR with `gh pr create`. Body: what changed, verification commands + results, deviations, and the trailer lines (`Built-with:`, `Tirion-session:`, see `AGENTS.md` §5). Append the round to `docs/BUILD_LOG.md`.
9. If CI or the **SonarQube Cloud Quality Gate** flags anything, fix it with Tirion in follow-up commits on the same PR. Never weaken tests, rules, exclusions or the gate.
10. Merge with a **merge commit** (`gh pr merge --merge --delete-branch`), never squash, so the found-and-fixed history stays visible. Then `git switch main && git pull`.

Never commit `.env`, tokens or `node_modules/`. Never install from the `@omega/*` npm scope (the packages are `@future-agi/omega-*`).

## Index and clock

| # | Task | Depends on | Who | Target (IST) | Status |
|---|------|-----------|-----|--------------|--------|
| 00 | [Tooling, model & target repo](00-tooling-and-target-repo.md) | — | **human** (Part A) + Part B: fork `comfy-typescript-sdk` | Dec 22 AM | todo |
| 01 | [Scaffold + CI + Sonar gate](01-scaffold-ci-sonar.md) | — | agent + **human** | Dec 22 AM | done |
| 02 | [Types, config, logger, manifest](02-core-types-config-logger.md) | 01 | agent | Dec 22 midday | done |
| 03 | [State: ledger, effects journal, quarantine](03-state-layer.md) | 02 | agent | Dec 22 midday | done |
| 04 | [Sonar & GitHub clients](04-sonar-github-clients.md) | 02, 03 | agent | Dec 22 afternoon | done |
| 05 | [Tirion worker](05-tirion-worker.md) | 02 | agent | Dec 22 afternoon | done |
| 06 | [Mutation runner](06-mutation-runner.md) | 02 | agent | Dec 22 afternoon | done |
| 07 | [Omega shift workflow](07-shift-workflow.md) | 03–06 | agent | Dec 22 late afternoon | done |
| 08 | [CLI, loop, preflight, demo mode](08-cli-loop-preflight-demo.md) | 07 | agent | Dec 22 evening | done |
| 09 | [Morning report](09-morning-report.md) | 02, 03 | agent | Dec 22 evening (parallel with 08) | done |
| 10 | [Pull-the-plug verification](10-pull-the-plug.md) | 08, 00 | agent + **human** | **T10 green: Dec 22 ~20:00 (day build) or Dec 23 ~08:00 (overnight build)** | in-progress |
| 12 | [Real 6.5 h unattended shift](12-unattended-shift.md) | 10, 09 | **human** (then hands-off) | **start as soon as 09 + 10 are green; absolute latest Dec 23 10:00** | todo |
| 11 | [README & disclosure](11-readme-disclosure.md) | 08, 10 | agent | during the shift | todo |
| 13 | [Demo, social & submission](13-demo-submission.md) | 12, 11 | **human** | **submit by Dec 23 21:00** | todo |
| S1 | [Stretch: review open PRs](S1-stretch-pr-review.md) | 12 running | optional | only if all else is done | todo |

The target times assume a daytime build. For an overnight build, shift them by the build duration; the **binding gates** are T10 green by Dec 23 ~08:00 and the shift started by Dec 23 10:00 IST.

If a task slips past its target, **cut scope** (see `plan.md` §8), don't push the shift later. A late shift cannot be recovered.

## Log (one line per merged task)

| Task | PR | Merged | Notes |
|------|----|--------|-------|
| 01 | [#1](https://github.com/spignelon/Gulaam/pull/1) | 2026-12-22 | Tirion, 4 rounds (1 review fix: TS5097); CI + SonarCloud gate green on PR and main; .env.example + npm install by maintainer |
| 02 | [#2](https://github.com/spignelon/Gulaam/pull/2) | 2026-12-22 | Tirion, 3 rounds (reviewer found unlimited-spend-on-NaN and swallowed corrupt manifest); Sonar 0 new issues, 95.2 % new coverage |
| 03 | [#3](https://github.com/spignelon/Gulaam/pull/3) | 2026-12-22 | Tirion, 2 rounds (reviewer: honest STATE log stage); Sonar 0 new issues, 96.2 % new coverage |
| 04 | [#4](https://github.com/spignelon/Gulaam/pull/4) | 2026-12-22 | Tirion, 3 rounds (reviewer: journalled commits, guarded reset; Sonar: 2 regex-backtracking issues fixed on the PR); 0 new issues, 98.4 % new coverage |
| 05 | [#5](https://github.com/spignelon/Gulaam/pull/5) | 2026-12-22 | Tirion, 2 rounds; real tirion smoke test passed; Sonar: 1 regex issue fixed on the PR; 0 new issues, 98.5 % new coverage |
| 06 | [#6](https://github.com/spignelon/Gulaam/pull/6) | 2026-12-22 | Tirion, 2 rounds; real run on events.ts 89.06 % kill-rate; **Sonar gate failed** (Reliability C, implicit map index) and was fixed on the PR |
| 07 | [#7](https://github.com/spignelon/Gulaam/pull/7) | 2026-12-22 | Tirion, 1 round (58 requests); crash-at-every-stage tests; Sonar 0 new issues, 94.9 % new coverage |
| 09 | [#8](https://github.com/spignelon/Gulaam/pull/8) | 2026-12-22 | Tirion, 2 rounds; Sonar gate FAILED (Reliability: `.sort()` without compare) → fixed by Tirion on the PR; 0 new issues, 97.0 % new coverage |
| 08 | [#9](https://github.com/spignelon/Gulaam/pull/9) | 2026-12-22 | Tirion, 4 rounds (real demo exposed a node_modules symlink → permission_fail, and LOCAL_ONLY shown as unfinished); 0 new issues, 98.0 % new coverage |
| fix | [#10](https://github.com/spignelon/Gulaam/pull/10) | 2026-12-22 | Found by a real run on the fork: a Stryker timeout wasted the Tirion retry → configurable timeout that never spends the retry; 0 new issues, 100 % new coverage |
| fix | [#11](https://github.com/spignelon/Gulaam/pull/11) | 2026-12-22 | Omega warned "no durable tool journal" after a real kill -9 → FileOmegaDurableTaskJournalStore + step annotations; 0 new issues, 100 % new coverage |
| 08 | [#9](https://github.com/spignelon/Gulaam/pull/9) | 2026-12-22 | Tirion, 4 rounds; real demo run: 5 files, kill-rates 90.6–100 % |
| fix | [#10](https://github.com/spignelon/Gulaam/pull/10) | 2026-12-22 | Stryker timeout no longer spends the Tirion retry (found by a real fork run) |
| fix | [#11](https://github.com/spignelon/Gulaam/pull/11) | 2026-12-22 | Durable Omega tool journal; kill -9 during Stryker resumed cleanly on the fork |
| docs | [#13](https://github.com/spignelon/Gulaam/pull/13) | 2026-12-22 | README, AGENTS.md, clean build log |
| docs | [#14](https://github.com/spignelon/Gulaam/pull/14) | 2026-12-22 | README provenance section and full tools list |
| fix | [#15](https://github.com/spignelon/Gulaam/pull/15) | 2026-12-22 | Crash-resume hardening + pull-the-plug script; Sonar issue found and fixed on the PR |
| chore | [#17](https://github.com/spignelon/Gulaam/pull/17) | 2026-12-22 | `.env.example`: Sonar test settings, generated-code exclude |
| feat | [#18](https://github.com/spignelon/Gulaam/pull/18) | 2026-12-22 | Omega depth: roles own tools, omega-sdk tracing, documented resume |
| feat | [#19](https://github.com/spignelon/Gulaam/pull/19) | 2026-12-22 | Coverage delta in report, child shutdown on signals, real reaper test |
