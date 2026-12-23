# Gulaam

**Coverage tells you what ran. Gulaam tells you what's proven.**

**G.U.L.A.A.M.**: **G**enerative **U**nit-test **L**ogic for **A**utomated **A**ssurance & **M**utation  
*Beyond test generation. Towards test intelligence.*

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=spignelon_Gulaam&metric=coverage)](https://sonarcloud.io/summary/new_code?id=spignelon_Gulaam)

Four [Omega](https://github.com/future-agi) agents that write the missing tests while you sleep, prove with mutation testing that they catch bugs, and merge only what SonarQube Cloud passes.

Built by **Team Malaai** for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), with **Tirion**, **Omega** and **SonarQube Cloud**.

![Gulaam: the night shift for your test suite](docs/images/title.jpg)

**[▶ Watch the demo video (3 minutes)](https://youtu.be/X7YQN7WjncM)**

**Contents:** [Problem](#the-problem) · [Solution](#the-solution) · [Results](#one-real-night) · [Screenshots](#see-it-work) · [Morning Report](#the-morning-report) · [Checklist](#hackathon-checklist) · [Run it](#run-it) · [Limits](#limits) · [Tools](#tools-used)

## The problem

> **Your tests pass. Your coverage is green. Your bug ships anyway.**

Let's suppose Maya is a software engineer building an app on [`@comfyorg/sdk`](https://github.com/Comfy-Org/comfy-typescript-sdk), the TypeScript SDK for [ComfyUI](https://github.com/Comfy-Org/ComfyUI) (152,000+ stars). Her users watch a progress bar while their images render. One Friday, a small "cleanup" drops a type check in the SDK:

```diff
- value: typeof data.value === "number" ? data.value : 0,
+ value: true ? data.value : 0,
```

CI runs, **all 1,204 tests pass**, coverage reads **94.1%**, and she ships. Now a progress event without a number hands her app something that is not a number. The tests ran that line, but **none checked what it did**.

![The type check is deleted and all tests still pass](docs/images/broken-line-passes.jpg)

### It is not just this one line

Two words first. **Coverage** is how much of the code your tests *run*. It does not tell you whether they would *notice* if that code were wrong.

- As per a [study by University of Waterloo researchers](https://www.cs.ubc.ca/~rtholmes/papers/icse_2014_inozemtseva.pdf) (2014), **high coverage does not mean good tests**. Across `31,000` test suites, the link between coverage and catching bugs was only `low to moderate` once the number of tests was taken into account.
- As per a [study of `21` open-source projects](https://arxiv.org/abs/1807.05030), about `9%` of the methods analysed (from `1%` to `46%`, depending on the project) could have their **code removed and no test would fail**.
- As per [researchers Fraser and Walkinshaw](https://doi.org/10.1002/stvr.1575) (2015), tests can meet the usual coverage targets and `still be misleading`.
- As per a [University of Toronto study](https://www.usenix.org/system/files/conference/osdi14/osdi14-paper-yuan.pdf) (2014), `77%` of `198` real system failures **could have been reproduced by a simple unit test**.
- As per a [University of Washington led study](https://homes.cs.washington.edu/~rjust/publ/mutants_real_faults_fse_2014.pdf) (2014), `73%` of `357` real bugs were linked to the small fake bugs that **mutation testing** plants. So breaking code on purpose is a good exam for tests.

As Dijkstra put it, testing can be used "to show the presence of bugs but never to show their absence" ([EWD303](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD303.html)). What a team *can* do is make its tests much harder to fool.

That is our chore for the Night Shift brief: strengthening weak tests overnight, with nobody watching. With the tests Gulaam wrote, the same broken line makes **3 tests fail** ([that PR was merged by hand the next morning](docs/NIGHT_RESULTS.md)).

![The same change now makes three tests fail](docs/images/broken-line-caught.jpg)

## The solution

Gulaam works the night shift on your tests. In simple words:

1. **Find** the file whose tests are weakest.
2. **Write** better tests for it, using Tirion.
3. **Check** them by breaking the code on purpose (mutation testing). If the tests don't notice, they are not good enough.
4. **Merge** them only if SonarQube Cloud approves.

Each step is done by one Omega agent, one file at a time.

```mermaid
flowchart LR
  S[Scout] --> T[TestForge] --> M[MutationJudge] --> G[Gatekeeper]
  M -- "kill-rate too low: one retry with the surviving mutants, then revert" --> Q[QUARANTINED]
  G -- "Quality Gate OK and 0 new issues" --> D[MERGED into fork main]
  G -- "anything else" --> R[REFUSED: draft PR, needs-human]
```

![Gulaam's four agents: Scout finds weak tests, TestForge writes better ones, MutationJudge checks they catch bugs, Gatekeeper merges only when SonarQube passes](docs/images/agent-crew.png)

| Agent | What it does | Hands off |
|---|---|---|
| **Scout** | Reads SonarQube Cloud coverage gaps and open issues, ranks files by risk, skips generated and quarantined files | The riskiest file |
| **TestForge** | Runs headless Tirion on a new branch to write tests only, then commits | A test commit |
| **MutationJudge** | Runs Vitest, then Stryker on that file. Below a 70% kill-rate, sends the surviving mutants back to Tirion once, then reverts and quarantines | A verified branch |
| **Gatekeeper** | Opens a draft PR, runs the SonarQube scan, and merges into the fork only on gate OK with zero new issues | A merge, or a `needs-human` PR |

Every file ends as `MERGED`, `REFUSED` or `QUARANTINED` (or `DEFERRED` / `LOCAL_ONLY`, explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

**Safe to leave running:** nothing merges without SonarQube; it survives `kill -9` without repeating commits, PRs or merges; it refuses to write to the upstream repo; and no model decides what runs, since git, Stryker, the scanner and the merge are deterministic steps.

## One real night

Target: [`PushpenderIndia/gulaam-target`](https://github.com/PushpenderIndia/gulaam-target), our fork of [`Comfy-Org/comfy-typescript-sdk`](https://github.com/Comfy-Org/comfy-typescript-sdk) (16 GitHub stars on 2026-12-23). Shift: 2026-12-22 20:04 to 2026-12-23 02:34 IST.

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

<table>
<tr>
<td width="50%"><b>Tirion building Gulaam</b><br><img src="docs/images/tirion-building.jpg" alt="A headless Tirion session editing source and running tests"></td>
<td width="50%"><b>Resume after kill -9</b><br><img src="docs/images/pull-the-plug-resume.jpg" alt="The restarted run resuming from its Omega checkpoint"></td>
</tr>
<tr>
<td width="50%"><b>Our PRs pass SonarQube too</b><br><img src="docs/images/sonar-on-our-prs.jpg" alt="A pull request with a passing quality gate"></td>
</tr>
</table>

## The Morning Report

When the shift ends, Gulaam leaves one page to read over coffee: what merged, what was refused or set aside and why, the coverage change, restarts and AI usage. It includes what went wrong, not only the wins.

![The Morning Report with shift totals and the correction](docs/images/morning-report.jpg)

Read the real one from our night: [Markdown](runs/night-shift-2026-12-22/morning-report.md) or [HTML](runs/night-shift-2026-12-22/morning-report.html). It says 11 files merged; the correct figure for the shift is **10**, as it also counted one merged before the shift began.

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

- **Do not create a `.env` for this.** The example file's placeholder key makes the budget check refuse to start. If you have one, prefix the command with `QUOTA_SOURCE=unlimited`.
- Pick a model with `TIRION_PROVIDER_PROFILE` and `TIRION_BASE_MODEL`. A run took about 5 minutes with `claude-sonnet-5-5`; for slower models raise `PULL_THE_PLUG_TIMEOUT` (default 1200 seconds).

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

Set the fork clone, its `owner/name` and its SonarQube project in `.env`; every setting is documented in [`.env.example`](.env.example). `RUN_MODE=local` skips push, PR, scan and merge. Output goes to `runs/`: the night log, a shift manifest and the Morning Report.

## Limits

- The one refusal was a scanner crash, not a failed gate; we did not capture its error text.
- The one quarantine was probably good work thrown away: 78 of 78 tests passed, but Tirion ended `incomplete`.
- No file fell below the 70% bar, so the retry with surviving mutants never ran that night.
- The bar is a floor, not proof: the [before and after counts](docs/BASELINE.md) are the real measure.
- It adds tests only, and does not fix Sonar issues in source files.

More, including a flaky test that got merged: [docs/NIGHT_RESULTS.md](docs/NIGHT_RESULTS.md).

## Tools used

- **Tirion** wrote all of Gulaam's source code, tests and scripts. Its models:
  - early development (T01, early T02): `nvidia/nemotron-3.5-super-vl:free` on OpenRouter's free tier
  - from 2026-12-22 ~11:00 IST, including the overnight shift: `claude-sonnet-5-5` through Tirion's `claude_code` provider, on the author's personal Claude plan (an earlier README wrongly said a paid model key)
- **Claude Code** was the supervisor. It wrote `plan.md`, `AGENTS.md`, the task specs, [docs/BASELINE.md](docs/BASELINE.md) and this version of the README and its `docs/` pages; wrote the Tirion briefs; reviewed diffs; ran checks and git bookkeeping; and built the scripts that recorded and edited the demo video. It wrote no code under `src/` or `tests/`.
- **By hand:** `.env.example` and `fixtures/demo-target/package-lock.json`, because Tirion has no network access and will not write `.env*` files.
- **Quality and platform:** SonarQube Cloud (`@sonar/scan`), Stryker, Vitest, GitHub CLI and Actions, OpenRouter.
- **Agent framework:** Omega (`@future-agi/omega-core`, `-sdk`, `-memory`).
- **Demo video:** voiceover by Microsoft's en-IN Neerja voice (through `edge-tts`), ffmpeg, tmux.

**Provenance:** this is personal work; no employer code, data, account or secret was used. `main`'s history was rewritten once on 2026-12-22 to remove commit trailers and supervisor notes, with no source changes. [Full account](docs/PROVENANCE.md).

## Name and license

"Gulaam" is the author's local-language word for "beautiful and intelligent". Licensed under the [MIT License](LICENSE).

---

<p align="center">Made by <b>Team Malaai</b>: Pushpender Singh · Aakansh Kasana · Priyadarshi Anand · Ujjawal Saini</p>
