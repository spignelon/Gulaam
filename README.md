# Gulaam

**Coverage tells you what ran. Gulaam tells you what's proven.**

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=coverage)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)

Gulaam is an overnight agent crew built on Omega. It reads SonarQube Cloud coverage gaps and issues on a TypeScript repo, has headless Tirion write tests, proves them with Stryker mutation testing, and merges into the fork's `main` only after SonarQube Cloud says yes. It then writes an honest Morning Report.

## Judge in 2 minutes

- Overnight log: [runs/night-shift-2026-12-22/night-shift.log](runs/night-shift-2026-12-22/night-shift.log) (6 h 30 m, one process, 0 restarts)
- Morning Report: [runs/night-shift-2026-12-22/morning-report.md](runs/night-shift-2026-12-22/morning-report.md) (and the [.html](runs/night-shift-2026-12-22/morning-report.html) next to it), [read with the correction below](#the-real-night-results-and-corrections)
- Pull-the-plug proof: [script-output.txt](runs/pull-the-plug-2026-12-22/script-output.txt) and [night-shift.log](runs/pull-the-plug-2026-12-22/night-shift.log) in the same folder (demo target, local mode); rerun with `bash scripts/pull-the-plug.sh`
- SonarQube Cloud: [Gulaam](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam) and [gulaam-target](https://sonarcloud.io/summary/new_code?id=spignelon_gulaam-target)
- PRs the agents opened: [PushpenderIndia/gulaam-target pull requests](https://github.com/PushpenderIndia/gulaam-target/pulls?q=is%3Apr)
- Sonar findings fixed by Tirion on our own PRs: [#4](https://github.com/spignelon/Gulaam/pull/4), [#5](https://github.com/spignelon/Gulaam/pull/5), [#6](https://github.com/spignelon/Gulaam/pull/6), [#8](https://github.com/spignelon/Gulaam/pull/8), [#15](https://github.com/spignelon/Gulaam/pull/15)
- Before and after: [docs/BASELINE.md](docs/BASELINE.md): the ten files merged during the shift went from 2,572 to 2,834 killed mutants (+262)

## Run pull-the-plug yourself

- Needs Node >= 22.18 and `tirion` on PATH with any provider configured. No GitHub login, SonarQube token or OpenRouter key.

```bash
git clone https://github.com/spignelon/Gulaam && cd Gulaam
npm ci
bash scripts/pull-the-plug.sh --fresh
```

- **Do not create a `.env` for this.** `.env.example` selects the OpenRouter quota reader with a placeholder key, and the budget check then refuses to start. If you already have a `.env`, run `QUOTA_SOURCE=unlimited bash scripts/pull-the-plug.sh --fresh`.
- To pick a provider or model, set `TIRION_PROVIDER_PROFILE` (names as in `tirion providers list`) and `TIRION_BASE_MODEL` in front of the command.
- It took about 5 minutes with `claude-sonnet-5-5`. For a slow model raise `PULL_THE_PLUG_TIMEOUT` (seconds per phase, default 1200).
- By hand: `npm run demo`, then `kill -9` the node process or press Ctrl-C while an item is running, then `npm run demo` again and read `runs/demo/night-shift.log`. After Ctrl-C the interrupted step is not recorded and runs again; finished steps are not repeated.

## What it does overnight

```mermaid
flowchart LR
  S[Scout] --> T[TestForge] --> M[MutationJudge] --> G[Gatekeeper]
  M -- "kill-rate too low: one retry with the surviving mutants, then revert" --> Q[QUARANTINED]
  G -- "Quality Gate OK and 0 new issues" --> D[MERGED into fork main]
  G -- "anything else" --> R[REFUSED: draft PR, needs-human]
```

1. **Scout** (deterministic): asks SonarQube Cloud for uncovered files, ranks them by `(uncovered lines + uncovered conditions) x complexity`, skips generated code (`TARGET_EXCLUDE_GLOBS`), test files, quarantined files and finished items, and pulls each file's open Sonar issues.
2. **TestForge**: makes a `gulaam/harden-<slug>` branch and runs headless `tirion` as a supervised child process to write or extend tests only. It is told about the file's open Sonar issues but must never edit source files, so it does not fix them. It commits the result.
3. **MutationJudge** (deterministic): runs Vitest, then file-scoped Stryker. The kill-rate is `killed / (killed + survived + timeout)` and must be at least `MIN_MUTATION_SCORE` (default 70). If not, the concrete surviving mutants go back to Tirion for **one** retry. If it still fails, the changes are reverted and the file is quarantined in `@future-agi/omega-memory`, so it is never retried.
4. **Gatekeeper**: pushes the branch, opens a draft PR, runs the SonarQube scan itself (`@sonar/scan` through `npx`) on the PR branch, and waits for the analysis. The scanner's working files go under `runs/scannerwork`, never into the target. It merges into the fork's `main` only on Quality Gate `OK` **and** zero new issues. Otherwise the item is `REFUSED`: the PR stays a draft, labelled `needs-human`, with a comment saying why. After a merge it re-scans `main`.

Each item ends as one of:

| Outcome | Meaning |
|---|---|
| `MERGED` | Mutation-verified, Sonar gate OK, zero new issues, merged into the fork |
| `REFUSED` | Sonar gate failed, new issues, or no verdict; draft PR left for a human |
| `QUARANTINED` | Tests failed the mutation bar, or Tirion could not finish; reverted, never retried |
| `DEFERRED` | Provider connection stayed down, or Stryker timed out twice; tests stay on the local branch, nothing pushed |
| `LOCAL_ONLY` | `RUN_MODE=local`: verified tests kept on a local branch, no push, PR, scan or merge |

## Why it is different

- **Mutation-tested, not coverage padding.** The whole suite must kill at least 70% of the file's mutants after the new tests are added. That is a floor, not proof that the new tests helped: every measured file already cleared it before Gulaam. See [docs/BASELINE.md](docs/BASELINE.md) for the measured difference.
- **Nothing merges without SonarQube.** The merge call itself throws unless the gate is OK with zero new issues.
- **Crash-safe and idempotent.** One Omega checkpoint thread per item, a durable Omega tool journal, and an append-only effects journal (`runs/effects.jsonl`) so commits, pushes, PRs, labels and merges each happen once.
- **Honest Morning Report.** Refusals, quarantines, surviving mutants, restarts and deferrals are listed plainly. Logs and manifests are append-only or written by the harness, never edited.
- **Quota-aware.** The per-call Tirion request cap and the number of affordable items are derived from the live remaining quota (OpenRouter key endpoint), `DAILY_REQUEST_CAP` or "unlimited", never from provider numbers hardcoded in the code. If the budget is short, an item is not started and the shift waits for `QUOTA_RESET_AT_UTC`.
- **Fork guard.** Gulaam refuses to start if `TARGET_GITHUB_REPO` equals `TARGET_UPSTREAM`, and every `gh` and `git push` write names the fork explicitly.

## How Omega is used

From `@future-agi/omega-core`, `-sdk` and `-memory` (1.9.0), in `src/`:

- **Workflow** (omega-core): `defineWorkflow`, `toolStep`, `agentStep`, `inputStep`, `outputStep`: one linear workflow per item (`src/workflow/shiftWorkflow.ts`).
- **Roles own their tools.** Scout, TestForge, MutationJudge and Gatekeeper are `agent`s (`src/workflow/roles.ts`) that each own the tool definitions of their steps (`agent.spec.tools` in Omega's registry). They are the same objects the workflow's `toolStep`s run.
- **Deterministic by design.** Every role agent also sets `deniedTools` to everything it owns, so no model is ever offered or able to call git, Stryker, the scanner or the merge; they run only as `toolStep`s. The only model call is Gatekeeper's PR-body `agentStep`. It is on when `PR_BODY_LLM` is `auto` or `on` (for `auto`, only while the live quota allows it) and the call budget has room, and it sees no tools. Otherwise, and on a refusal, a rate limit or a provider error, a deterministic template writes the body.
- **App-level APIs and tracing** (omega-sdk): `createOmega`, `agent` and `tool` come from `@future-agi/omega-sdk`. `traced(...)` spans wrap the headless Tirion invocation (`tirion.invoke`), the Stryker run (`stryker.run`), the Sonar scan (`sonar.scan`) and the gate wait (`sonar.gate`). `setTraceSink` installs a sink that appends one JSON line per span to `runs/omega/traces.jsonl` (append-only, tolerant of a truncated last line; a write failure is logged and never stops the shift). The Morning Report has an "Omega traces" section: span count, total and median duration per kind and name, or "none recorded".
- **Resume.** `createOmega(...).runWorkflow` runs each item as a thread, with `createWorkflowCheckpointer` + `FileWorkflowRunStore` (`runs/omega/workflow-runs.json`, `durability: 'sync'`) as the resume source of truth, and `FileOmegaDurableTaskJournalStore` (`runs/omega/tool-journal.json`) so a resume replays what finished. Omega 1.9.0 has no public API to resume a *failed* thread from its last checkpoint (`resumeWorkflow` and the runner's `resume` run outside the thread store and return a new run id). So `src/workflow/omegaResume.ts` sets the checkpointer's own running marker, `WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY` (exported by omega-core), on a failed record. That constant is public, but writing it from outside the checkpointer is not documented; `tests/omegaResume.test.ts` fails if it changes.
- **Call budget.** The PR-body provider is the physical provider, wrapped by `withCallBudget`, then by `createRetryingModelProvider` (that order; the reverse throws). The cap is derived from the shift (`plannedItems x (retries + 1)`), never a fixed number. `withCallBudget` comes from `@future-agi/omega-core/testing`: Omega 1.9.0 exports no model-call budget from the omega-core root, `/framework` or omega-sdk, so this is the only primitive available and it wraps the provider in production on purpose.
- `FileMemoryStore` from `@future-agi/omega-memory` holds the quarantine list (`runs/memory/`).

## Target

Our fork [`PushpenderIndia/gulaam-target`](https://github.com/PushpenderIndia/gulaam-target) of [`Comfy-Org/comfy-typescript-sdk`](https://github.com/Comfy-Org/comfy-typescript-sdk) (MIT, TypeScript, Vitest). Gulaam only ever writes to the fork, never to upstream.

## Quick start

Prerequisites: Node >= 22.18; `tirion` on `PATH` with a provider configured; `gh` logged in; `SONAR_TOKEN` in the environment for real mode.

```bash
npm ci
cp .env.example .env        # then set the values; .env is gitignored
npm run preflight           # checks tools, auth, budget, target and fork guard; exits non-zero if a shift cannot start
npm run demo                # local mode on fixtures/demo-target: real Tirion + Vitest + Stryker, no push/PR/merge
npm run start:once          # one item end to end, then stop
npm run start               # the overnight shift (SHIFT_DURATION_HOURS, default 6.5)
npm run report              # regenerate runs/morning-report.{md,html} from saved state
```

The demo and pull-the-plug need no `.env`; `cp .env.example .env` is for real mode.

`--hours <n>` and `--cycle-minutes <n>` override `SHIFT_DURATION_HOURS` and `CYCLE_INTERVAL_MINUTES`. Settings are read from the environment and `.env` (see `.env.example`; real environment variables win).

**`RUN_MODE`**
- `real` (default): talks to SonarQube Cloud and GitHub. Requires `TARGET_REPO_PATH` (absolute path to the fork clone), `TARGET_GITHUB_REPO`, `SONAR_TARGET_PROJECT_KEY` and `SONAR_TARGET_ORG`.
- `local`: coverage is measured with the target's own Vitest. Tests are written, mutation-checked and committed to a local branch. Nothing is pushed, no PR is opened, no Sonar scan runs, nothing merges (outcome `LOCAL_ONLY`).

The optional `SONAR_TARGET_TESTS` (default `src,test`; only directories that exist in the target are passed to the scanner), `SONAR_TARGET_TEST_INCLUSIONS` (default `**/*.test.ts,**/*.spec.ts,test/**`) and `SONAR_TARGET_SOURCE_EXCLUSIONS` (default: the same patterns as the test inclusions) settings are comma-separated lists that classify the target's test files for the Sonar scan.

`npm run demo` forces `RUN_MODE=local` on a throwaway git copy of `fixtures/demo-target` under `runs/demo/` (its own log, manifest, checkpoints and effects journal), and runs for 1 hour with 1-minute cycles. It is a reproducibility aid, not the overnight run.

## Pull-the-plug test (manual)

1. `npm run start:once`
2. While it runs (for example during Stryker), `kill -9` the process.
3. Run `npm run start:once` again.

Expected, and visible in `runs/night-shift.log`: the shift is logged as resumed after a restart, the item logs `resuming from Omega checkpoint ...` and continues at its next step, and an item that already finished logs `skipped (checkpoint)`. `runs/effects.jsonl` holds each effect key once. For the demo, use `npm run demo` instead and look under `runs/demo/`.

**Automated:** `bash scripts/pull-the-plug.sh [--fresh] [marker-regex]` runs the real demo pipeline (`npm run demo`, so it needs a configured Tirion model), waits for the marker line (by default TestForge's handoff to the mutation check), `kill -9`s the Gulaam node process mid-item, restarts, and asserts: (a) the log shows the restart and the Omega resume, (b) no step that finished before the kill ran again, (c) every key in `runs/demo/effects.jsonl` appears once, (d) no Tirion or Stryker process of the first run is still alive. It prints PASS or FAIL for each and exits non-zero on any failure. `--fresh` deletes `runs/demo/` first, and `PULL_THE_PLUG_TIMEOUT` (seconds, default 1200) bounds each wait.

On restart, Gulaam first kills any Tirion, Stryker, Vitest or scanner process group a killed run left behind (logged as `[RECOVERY]`), and each resumed step re-checks out the item's own branch.

## What you get in the morning

- `runs/night-shift.log`: one ISO-8601 line per event, plus a `[HEARTBEAT]` line every `HEARTBEAT_MINUTES` while idle.
- `runs/shift-manifest.json`: start and end, pid, Node version, Gulaam git SHA, redacted config, restart count, and the SHA-256 of the finished log.
- `runs/morning-report.html` (one self-contained file) and `runs/morning-report.md`: what merged, what was refused or quarantined and why, crash-resilience figures, and Tirion usage.

The log and report of the 6.5-hour shift are in [runs/night-shift-2026-12-22/](runs/night-shift-2026-12-22/).

## The real night: results and corrections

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

### What went wrong

- The one refusal was a SonarScanner crash (exit code 1; its error text was not captured), not a Quality Gate rejection. Gulaam refuses when there is no verdict.
- The one quarantine was a Tirion run that ended `incomplete`; those tests were never mutation-tested. Tirion's saved result for `src/sdk/assets.ts` reports 78 of 78 tests passing, but the run ended `incomplete`, so Gulaam discarded the tests. That was probably wasted good work. No file fell below the 70% bar, so the retry with surviving mutants was not exercised that night. The only retry followed two failing tests in the Vitest run. Those two tests were in `src/sdk/jobs.test.ts`, not in the file being worked on; Gulaam does not re-run Vitest to rule out a flaky test.
- Gulaam merged a load-sensitive test (fork PR #6, a very long run of trailing slashes). 27 minutes later it timed out at 5 s in Stryker's initial test run and deferred `src/sdk/events.ts` to the next cycle. The next cycle started the item's workflow again from the beginning, and the effects journal kept the finished Tirion rounds and commits from being repeated.
- Fork PR #6's model-written description says a targeted issue was resolved. It was not: `typescript:S8786` in `src/sdk/client.ts` is still open.
- The model-written descriptions of fork PRs #1, #2, #9 and #10 state a SonarQube result (for example "gate approved") although they were written before the scan ran. All four passed the gate afterwards. Since [#26](https://github.com/spignelon/Gulaam/pull/26) such text is rejected and replaced by the template.
- The shift's PRs change tests only, so Stryker is the real quality check and the Sonar gate is the merge lock.

### After the shift

On 2026-12-23 fork PR #7 was re-scanned by hand on the same commit (gate OK, 0 new issues) and merged by hand, with a comment on the PR. It is not counted in the shift's results. [PR #26](https://github.com/spignelon/Gulaam/pull/26) fixed four defects found in review: Ctrl-C lost the file being worked on, an old remote branch could be merged unverified, PR descriptions could claim Sonar results, and the demo needed an OpenRouter key.

## How it was built

Gulaam was built by Tirion: every PR records its Tirion session, and SonarQube Cloud findings were fixed by Tirion in follow-up commits on the same PR (see [docs/BUILD_LOG.md](docs/BUILD_LOG.md)).

### Tools

- **Tirion** wrote all of Gulaam's source code, tests and scripts. Every code PR records its Tirion session id.
- **Tirion's models:**
  - Development rounds for T01 and early T02: `nvidia/nemotron-3.5-super-vl:free` through OpenRouter's free tier.
  - From 2026-12-22 ~11:00 IST: `claude-sonnet-5-5` through Tirion's `claude_code` provider, on the author's personal Claude plan.
  - The overnight shift: `claude-sonnet-5-5` through Tirion's `claude_code` provider, on the author's personal Claude plan. An earlier version of this README wrongly said a paid model key.
- **Claude Code** was the supervisor:
  - It wrote `plan.md`, `AGENTS.md` and the task specs in `tasks/`.
  - It wrote each Tirion brief and reviewed every diff.
  - It ran the checks and did the git, PR and merge bookkeeping.
  - It built the scripts that recorded and edited the demo video.

  It wrote no code under `src/` or `tests/`. Tirion has no network access, so the maintainer generated two files by hand: `.env.example` (copied from `plan.md`) and `fixtures/demo-target/package-lock.json` (made with `npm install`).
- **Quality and platform tools:**
  - SonarQube Cloud, with scans through `@sonar/scan`.
  - Stryker (`@stryker-mutator/core`, `@stryker-mutator/vitest-runner`).
  - Vitest.
  - GitHub CLI (`gh`) and GitHub Actions.
  - OpenRouter (model access and the live quota endpoint).
- **Agent framework:** Omega (`@future-agi/omega-core`, `-sdk`, `-memory`).
- **Demo video:** Sarvam TTS for the voiceover, ffmpeg for editing, and tmux for the terminal recordings.

## Provenance

- **The plan was personal from the start.** Tirion's `claude_code` provider has always run on the author's personal Claude plan.
- **Old PR commits contain a wrong statement.** The build log in the commits of PRs #1–#12 calls that plan an "employer Team plan" or a "Team plan". That was a mistaken assumption by the supervisor (Claude Code) and was never true. No employer code, data, account or secret was used at any point.
- **What the 22 December rewrite did.** At about 16:37 IST on 2026-12-22, `main` was rewritten and force-pushed. The rewrite removed commit trailers (`Co-Authored-By` and `Supervised-by` lines naming Claude Code) and the supervisor's process notes (`CLAUDE.md`, `tasks/AUTOPILOT.md`, `tasks/HANDOVER.md`, `tasks/BLOCKED.md`, and the old `docs/BUILD_LOG.md`). The rewrite changed no source code, tests or configuration: the tree under `src/`, `tests/`, `fixtures/`, `.github/` and `package*.json` is identical before and after.
- **Effect on the PRs.** Because of the rewrite, the merge commits of PRs #1–#11 are no longer ancestors of `main`. The PRs themselves, their original commits, the SonarQube Cloud analyses and Tirion's follow-up fixes are unchanged on GitHub and remain the record of how Gulaam was built.
- **No further rewrites.** History will not be rewritten again; corrections are made in new commits.

## Name and license

"Gulaam" is the author's local-language word for "beautiful and intelligent". Licensed under the [MIT License](LICENSE).
