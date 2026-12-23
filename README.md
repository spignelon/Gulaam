# Gulaam

**Coverage tells you what ran. Gulaam tells you what's proven.**

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=coverage)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)

Gulaam is a night shift for your test suite: a crew of four [Omega](https://github.com/future-agi) agents that writes the missing tests while you sleep, proves with mutation testing that they can catch bugs, and merges only what SonarQube Cloud passes. In the morning it tells you what it did, including what went wrong.

Built by **Team Malaai** for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), with **Tirion**, **Omega** and **SonarQube Cloud**.

![Gulaam: the night shift for your test suite](docs/images/title.jpg)

**Contents:** [Problem](#the-problem) · [Solution](#the-solution) · [Results](#one-real-night) · [Screenshots](#see-it-work) · [Hackathon checklist](#hackathon-checklist) · [Run it](#run-it) · [Limits](#what-went-wrong-and-what-it-does-not-do) · [Tools used](#tools-used)

## The problem

> **Your tests pass. Your coverage is green. Your bug ships anyway.**

### Maya's Friday

*Maya is made up. The line of code, the deleted check and the passing tests are real.*

Maya builds an app on [`@comfyorg/sdk`](https://github.com/Comfy-Org/comfy-typescript-sdk), Comfy-Org's TypeScript SDK for running [ComfyUI](https://github.com/Comfy-Org/ComfyUI) workflows. Her users watch a progress bar while their images render.

On Friday afternoon, a small "cleanup" drops one type check in the SDK:

```diff
- value: typeof data.value === "number" ? data.value : 0,
+ value: true ? data.value : 0,
```

CI runs. **1,204 tests pass.** The SDK's coverage is **94.1%**, and this line is covered. She ships.

Now any progress event without a numeric value hands her app something that is not a number, where it used to get `0`. No test noticed, because tests ran the line but **none checked what it did**.

![The type check is deleted and all tests still pass](docs/images/broken-line-passes.jpg)

Coverage was there. The test cases were too weak to catch the bug.

### This is not one unlucky line

| What researchers found | Source |
|---|---|
| Across **31,000 test suites** on programs of up to 724,000 lines, coverage had only a **low to moderate** correlation with fault detection once suite size was controlled for. It "should not be used as a quality target". | [Inozemtseva & Holmes, ICSE 2014](https://www.cs.ubc.ca/~rtholmes/papers/icse_2014_inozemtseva.pdf) |
| **Pseudo-tested methods**, which tests run but never really check, existed in **every project studied** (28,000+ methods analysed). | [Vera-Pérez et al., Empirical Software Engineering](https://arxiv.org/abs/1807.05030) |
| Coverage-style criteria "can be impractical and may be misleading even if they are satisfied". | [Fraser & Walkinshaw, STVR 2015](https://doi.org/10.1002/stvr.1575) |
| In 198 real production failures of distributed systems, **77% could be reproduced by a unit test**. In **58%** of the catastrophic ones, simple testing of error-handling code could easily have found the fault. | [Yuan et al., OSDI 2014](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-yuan.pdf) |
| **Mutation testing** (break the code on purpose, see if a test fails) tracks real fault detection independently of coverage. **73%** of 357 real faults were coupled to such artificial bugs. | [Just et al., FSE 2014](https://homes.cs.washington.edu/~rjust/publ/mutants_real_faults_fse_2014.pdf) |

No test suite can prove code is bug-free. As Dijkstra put it, testing can be used "to show the presence of bugs but never to show their absence" ([EWD303](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD303.html)). What a team *can* do is make its tests much harder to fool.

### The chore nobody does

The Night Shift brief: **pick a boring developer chore, and build AI agents that do it overnight without you.**

Our chore is strengthening tests: finding the code they do not really check, writing better ones, and proving they are better. It is slow, dull work that loses to every feature deadline. An agent doing it unwatched must also be safe: no unverified merges, no repeated work after a crash, no flattering report.

With the tests Gulaam wrote that night, Maya's broken line now makes **3 tests fail**. (The PR with these tests was [merged by hand the next morning](docs/NIGHT_RESULTS.md).)

![The same change now makes three tests fail](docs/images/broken-line-caught.jpg)

## The solution

Four Omega agents, one crash-safe workflow per file.

```mermaid
flowchart LR
  S[Scout] --> T[TestForge] --> M[MutationJudge] --> G[Gatekeeper]
  M -- "kill-rate too low: one retry with the surviving mutants, then revert" --> Q[QUARANTINED]
  G -- "Quality Gate OK and 0 new issues" --> D[MERGED into fork main]
  G -- "anything else" --> R[REFUSED: draft PR, needs-human]
```

| Agent | What it does | Hands off |
|---|---|---|
| **Scout** | Reads SonarQube Cloud coverage gaps and open issues, ranks files by risk, skips generated and quarantined files | The riskiest file |
| **TestForge** | Runs headless Tirion on a new branch to write tests only, then commits | A test commit |
| **MutationJudge** | Runs Vitest, then Stryker on that file. Below a 70% kill-rate, sends the surviving mutants back to Tirion once, then reverts and quarantines | A verified branch |
| **Gatekeeper** | Opens a draft PR, runs the SonarQube scan, and merges into the fork only on gate OK with zero new issues | A merge, or a `needs-human` PR |

Every file ends as `MERGED`, `REFUSED` or `QUARANTINED` (or `DEFERRED` / `LOCAL_ONLY`, explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

**Why you could leave it running**

- **Nothing merges without SonarQube.** The merge call itself throws unless the gate is OK with zero new issues.
- **It survives `kill -9`.** Omega checkpoints each file, and a journal of side effects makes commits, pushes, PRs and merges happen once.
- **It cannot write upstream.** It refuses to start if the target repo is the upstream one.
- **No model decides what runs.** Git, Stryker, the scanner and the merge are deterministic tool steps. Models only write tests (Tirion) and, optionally, the PR description.
- **It is honest in the morning.** Refusals, quarantines, surviving mutants and restarts are listed plainly.

## One real night

Target: [`PushpenderIndia/gulaam-target`](https://github.com/PushpenderIndia/gulaam-target), our fork of [`Comfy-Org/comfy-typescript-sdk`](https://github.com/Comfy-Org/comfy-typescript-sdk) (npm name `@comfyorg/sdk`; 16 GitHub stars on 2026-12-23). It is the TypeScript client for [ComfyUI](https://github.com/Comfy-Org/ComfyUI) (152,000+ stars). Shift: 2026-12-22 20:04 to 2026-12-23 02:34 IST.

| Measure | Result |
|---|---|
| Unattended run | 6 h 30 m, one process, 0 restarts |
| Files worked | 12 |
| Merged after a SonarQube pass | **10** |
| Refused | 1 (the scanner crashed, so there was no verdict) |
| Quarantined | 1 (Tirion could not finish) |
| SonarQube coverage | 94.8% → **97.5%** |
| Mutants killed in the 10 merged files | 2,572 → **2,834** (+262, [method](docs/BASELINE.md)) |

The generated Morning Report says 11 merged out of 13 files, because it also counted one file merged before the shift began. The table above is the corrected figure; the report and logs are left unedited. [Full corrections](docs/NIGHT_RESULTS.md).

**Evidence:** [night log](runs/night-shift-2026-12-22/night-shift.log) · [Morning Report](runs/night-shift-2026-12-22/morning-report.md) ([HTML](runs/night-shift-2026-12-22/morning-report.html)) · [pull-the-plug output](runs/pull-the-plug-2026-12-22/script-output.txt) · [agents' PRs](https://github.com/PushpenderIndia/gulaam-target/pulls?q=is%3Apr) · SonarQube: [Gulaam](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam), [target](https://sonarcloud.io/summary/new_code?id=spignelon_gulaam-target)

## See it work

Screenshots from our demo video.

**Tirion building Gulaam**

![A headless Tirion session editing Gulaam's source and running tests](docs/images/tirion-building.jpg)

**Pull the plug:** `kill -9` during mutation testing, then the same command resumes from the Omega checkpoint without calling Tirion again.

![The restarted run resuming from its Omega checkpoint](docs/images/pull-the-plug-resume.jpg)

**The night, from the committed log**

![Merged, quarantined and refused lines from the overnight log](docs/images/night-log.jpg)

**Our own PRs go through SonarQube too**

![A Gulaam pull request with a passing SonarQube Cloud quality gate](docs/images/sonar-on-our-prs.jpg)

**The Morning Report**

![The Morning Report with shift totals and the correction](docs/images/morning-report.jpg)

## Hackathon checklist

| Requirement | Where to see it |
|---|---|
| Built with Tirion | Tirion session ids on the code PRs, and [docs/BUILD_LOG.md](docs/BUILD_LOG.md) |
| Runs on Omega | `@future-agi/omega-core`, `-sdk`, `-memory` 1.9.0 ([how](docs/ARCHITECTURE.md#how-omega-is-used)) |
| Quality gate passing on `main` | [SonarQube Cloud](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam) |
| 6+ hours unattended, timestamped | [night-shift.log](runs/night-shift-2026-12-22/night-shift.log) |
| Survives pull-the-plug | [script output](runs/pull-the-plug-2026-12-22/script-output.txt) and [its log](runs/pull-the-plug-2026-12-22/night-shift.log) (demo target, local mode) |
| Agents act on SonarQube results | Scout picks files from Sonar coverage and reads open issues |
| Tirion makes every code change, SonarQube gates every agent merge | TestForge and Gatekeeper, above |
| Sonar findings fixed by Tirion on our PRs | [#4](https://github.com/spignelon/Gulaam/pull/4), [#5](https://github.com/spignelon/Gulaam/pull/5), [#6](https://github.com/spignelon/Gulaam/pull/6), [#8](https://github.com/spignelon/Gulaam/pull/8), [#15](https://github.com/spignelon/Gulaam/pull/15) |

## Run it

### Try pull-the-plug (no accounts or tokens)

Needs Node >= 22.18 and `tirion` on `PATH` with any provider configured.

```bash
git clone https://github.com/spignelon/Gulaam && cd Gulaam
npm ci
bash scripts/pull-the-plug.sh --fresh
```

It runs the real pipeline on `fixtures/demo-target`, kills it with `kill -9` mid-file, restarts it, and prints PASS or FAIL for: the resume happened, no finished step ran again, every side effect appears once, and no child process was left behind.

- **Do not create a `.env` for this.** `.env.example` holds a placeholder OpenRouter key and the budget check would refuse to start. If you already have one, prefix the command with `QUOTA_SOURCE=unlimited`.
- Pick a model with `TIRION_PROVIDER_PROFILE` (names as in `tirion providers list`) and `TIRION_BASE_MODEL`.
- It took about 5 minutes with `claude-sonnet-5-5`. For a slower model raise `PULL_THE_PLUG_TIMEOUT` (seconds per phase, default 1200).
- By hand: `npm run demo`, `kill -9` the node process while a file is in progress, run `npm run demo` again, and read `runs/demo/night-shift.log`.

### Run a real shift

Also needs `gh` logged in, a fork you own with SonarQube Cloud set up, and `SONAR_TOKEN`.

```bash
npm ci
cp .env.example .env        # set the values; .env is gitignored
npm run preflight           # checks tools, auth, budget, target and fork guard
npm run start:once          # one file end to end
npm run start               # the overnight shift (6.5 hours by default)
npm run report              # rebuild the Morning Report from saved state
```

| Setting | Meaning |
|---|---|
| `TARGET_REPO_PATH`, `TARGET_GITHUB_REPO` | The local clone of your fork, and its `owner/name` |
| `SONAR_TARGET_PROJECT_KEY`, `SONAR_TARGET_ORG` | The fork's SonarQube Cloud project |
| `RUN_MODE` | `real` (default), or `local`: no push, PR, scan or merge |
| `SHIFT_DURATION_HOURS`, `CYCLE_INTERVAL_MINUTES` | Shift pacing (also `--hours`, `--cycle-minutes`) |
| `MIN_MUTATION_SCORE` | Kill-rate a file must reach (default 70) |
| `QUOTA_SOURCE` | `openrouter-key` (live quota), `static` or `unlimited` |

All settings are documented in [`.env.example`](.env.example).

You get `runs/night-shift.log` (timestamped events and heartbeats), `runs/shift-manifest.json`, and `runs/morning-report.html` and `.md`.

## What went wrong, and what it does not do

- **The one refusal** was a SonarScanner crash, not a failed gate. We did not capture its error text. That PR was re-scanned and merged by hand the next morning.
- **The one quarantine** was probably good work thrown away: Tirion reported 78 of 78 tests passing but ended `incomplete`.
- **The retry with surviving mutants never ran that night**, because no file fell below 70%.
- **The 70% bar is a floor, not proof** that the new tests helped: every measured file cleared it beforehand. [The before and after counts](docs/BASELINE.md) are the real measure.
- **It adds tests only.** It does not fix Sonar issues in source files.
- **A load-sensitive test got merged** and later deferred another file by one cycle.
- **Some model-written PR descriptions claimed results they could not know.** Such text is now rejected ([#26](https://github.com/spignelon/Gulaam/pull/26)).

Details: [docs/NIGHT_RESULTS.md](docs/NIGHT_RESULTS.md).

## Tools used

- **Tirion** wrote all of Gulaam's source code, tests and scripts. Its models:
  - early development (T01, early T02): `nvidia/nemotron-3.5-super-vl:free` on OpenRouter's free tier
  - from 2026-12-22 ~11:00 IST, including the overnight shift: `claude-sonnet-5-5` through Tirion's `claude_code` provider, on the author's personal Claude plan (an earlier README wrongly said a paid model key)
- **Claude Code** was the supervisor. It wrote `plan.md`, `AGENTS.md`, the task specs, [docs/BASELINE.md](docs/BASELINE.md) and this version of the README and its `docs/` pages; wrote the Tirion briefs; reviewed diffs; ran checks and git bookkeeping; and built the scripts that recorded and edited the demo video. It wrote no code under `src/` or `tests/`.
- **By hand:** `.env.example` and `fixtures/demo-target/package-lock.json`, because Tirion has no network access and will not write `.env*` files.
- **Quality and platform:** SonarQube Cloud (`@sonar/scan`), Stryker, Vitest, GitHub CLI and Actions, OpenRouter.
- **Agent framework:** Omega (`@future-agi/omega-core`, `-sdk`, `-memory`).
- **Demo video:** ElevenLabs voiceover, ffmpeg, tmux.

**Provenance:** this is personal work; no employer code, data, account or secret was used. `main`'s history was rewritten once on 2026-12-22 to remove commit trailers and supervisor notes, with no source changes. [Full account](docs/PROVENANCE.md).

## Name and license

"Gulaam" is the author's local-language word for "beautiful and intelligent". Licensed under the [MIT License](LICENSE).
