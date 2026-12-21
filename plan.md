# plan.md — Gulaam (Night Shift Hackathon Master Plan, v2)

> **Project:** **Gulaam** *(the author's local-language word meaning "beautiful and intelligent"; explained in the README)*
> **Hackathon:** WeMakeDevs Night Shift (Sonar + Future AGI) — https://www.wemakedevs.org/hackathons/nightshift
> **Hard deadline:** Wed **Dec 23, 2026, 11:59 PM IST**
> **Concept:** An overnight Omega agent crew that finds the least-tested code in a real TypeScript repo (via SonarQube Cloud), has headless **Tirion** write tests for it, **proves the tests are not hollow with mutation testing**, and only opens a PR when the SonarQube Cloud Quality Gate is green. Anything it can't make trustworthy is reverted and reported honestly in a Morning Report.

v2 changes (from a mock-judge audit): realistic quota math, Tirion-as-executor for the build itself, Omega's native checkpointer, a judge-reproducible `--demo` mode, scope cuts, and a compressed timeline. Original ideas that were cut live in `tasks/S1-stretch-pr-review.md`.

---

## 1. Rules that can disqualify us (from the official rules page)

| Rule | What we do |
|---|---|
| Built with **Tirion** as the main tool; others must be listed in the README | Tirion writes all the code. Claude Code supervises (`tasks/AUTOPILOT.md`: briefs Tirion, reviews, runs checks, feeds failures back, handles git/PR/merge) and is disclosed in the README. Each PR carries `Built-with:`, `Supervised-by:` and the Tirion `session_id`; `docs/BUILD_LOG.md` records every round. |
| Agents run on **Omega** (`@future-agi/omega-core`, `-sdk`, `-memory`). Never `@omega/*` | Verified published at 1.9.0. CI greps for `@omega/`. |
| Public repo, OSS license, README, no secrets; repo and SonarQube project created **during** the hackathon (Dec 17–23) | Repo created Dec 21; MIT license; `.env` gitignored; secret scan in CI. |
| `main` passes the event's SonarQube Cloud gate, **never weakened**, on real code | Sonar scan from the very first code PR; no gate or rule edits. |
| **6+ hours in a row, untouched**, timestamped log in `runs/` | Single unattended run, heartbeat log lines, run manifest. Answering any prompt counts as touching. |
| **Pull-the-plug**: kill mid-job, restart, resume without redoing finished work | Omega checkpointer + effects journal + scripted test. Judges run it themselves on finalists. |
| Demo ≤ 3 min showing Tirion, agents running, pull-the-plug | Plan in §7. |
| **Faked logs, staged demos or recycled projects = disqualification** | Logger is append-only, a manifest records start/end/pid/git SHA/log hash, no hand-edited logs, demo shows real runs. |
| No employer code, data or secrets | Target is a public OSS fork. |

---

## 2. Scoring map (100 points, finalists)

| Criterion | Pts | How Gulaam earns it |
|---|---|---|
| Tirion + SonarQube (Sonar) | 25 | Tirion builds Gulaam *and* is the agents' coding worker. Sonar issues are found on our own PRs and **fixed by Tirion in visible follow-up commits** (merge commits, not squash, so the history shows it). Gate green on real code. |
| Omega use (Future AGI) | 25 | Four named roles hand work to each other (structured like cookbook 46 planner/solver/verifier, with Tirion supervised as a CLI worker per recipe 52 if its API fits, and each handoff logged); state in Omega's own `createWorkflowCheckpointer` + `FileWorkflowRunStore`; `@future-agi/omega-memory` for quarantine; long unattended run with a readable log. |
| Tools working together (Sonar + Future AGI) | 20 | The page's scale is **Good** (built with Tirion, runs on Omega), **Better** (Omega agents read SonarQube results such as failed checks or open issues and act on them), **Best** (Omega agents hand *every* code change to Tirion, and *nothing is merged until SonarQube passes it*). We target Best: Sonar supplies the queue (coverage **and** open issues) → Omega agents dispatch every edit to Tirion → Stryker verifies → Gulaam merges into the fork **only after** the Sonar gate passes with zero new issues; otherwise the item is REFUSED and reported. Tie-breaks go to this score. |
| Would a real team leave this running? (WeMakeDevs) | 20 | Mutation-verified tests, hard timeouts, automatic revert, quota guard, honest report. |
| Demo video | 10 | §7. |
| Bonus: Best Morning Report | AirPods | The page asks for a report that is "clear, useful, honest about what went wrong and fun to read". "Refused to Merge" is the star; the tone has to be genuinely readable and a little fun, not just correct. |
| Bonus: social post / Omega star | Keychron / HomeView | Star `future-agi/omega`; post on X + LinkedIn before deadline. |

---

## 3. Two repositories + a demo target

1. **`Gulaam`** (this repo): the engine. Public, MIT, Sonar-gated.
2. **`gulaam-target`**: a fork of **`Comfy-Org/comfy-typescript-sdk`** (MIT, TypeScript, Vitest, ~32 source files; chosen over alternatives because it uses Vitest natively and is actively maintained). It is a public open-source project we are allowed to fork; it is not employer code. Connected to SonarQube Cloud with a baseline scan; Stryker + `@stryker-mutator/vitest-runner` installed and confirmed on one file.
   - **Setup is done by Claude Code** (T00 Part B): fork, clone, verify tests and coverage, find generated files to exclude, install Stryker. Setting up a target is not Gulaam's code, so this does not conflict with "Tirion builds Gulaam".
   - **Safety rule:** on a fork, `gh pr create` defaults to the *upstream* repo. Gulaam must **never** open PRs, push, or comment on `Comfy-Org/*`. Every `gh`/git write names `--repo $TARGET_GITHUB_REPO` explicitly, and `githubClient` refuses to run if `TARGET_GITHUB_REPO` equals the upstream or isn't owned by us (`TARGET_UPSTREAM`).
   - **Coverage precondition:** the repo already has many tests. If `vitest run --coverage` shows too few files under ~80% to feed a 6.5 h shift (preflight needs enough candidates for the affordable item count, ideally >= 6), Claude Code stops (asks the user, or in an unattended session writes `tasks/BLOCKED.md`) rather than switching targets silently.
   - **Sonar analysis of the target is triggered by Gulaam, not by GitHub Actions** (forks have Actions disabled by default, and we don't want secrets on the fork). The baseline scan and every PR scan run the SonarQube scanner locally with `SONAR_TOKEN` from the environment.
   - **Generated code** (the repo has an `openapi-ts` generation step) is excluded from the Scout queue via `TARGET_EXCLUDE_GLOBS`.
   - Keep the upstream `LICENSE`; the README credits the upstream project.
3. **`fixtures/demo-target/`** (inside Gulaam): a tiny TS + Vitest package with deliberately under-tested modules. `npm run demo` runs the **real** pipeline (real Tirion, real Vitest, real Stryker) against it in **local mode** (local branches/commits, no push, no PR, no Sonar polling on the target). This lets a judge reproduce the pull-the-plug test without our fork, GitHub write access or a target Sonar project. It is a reproducibility aid, not a substitute for the real run, and is labelled as such.

---

## 4. Model & quota strategy (free models supported; the budget is read live)

**The v1 mistake:** it treated one `tirion --prompt` as one model call. A headless Tirion run is an agent loop of many model requests (read files, edit, run tests). Quota, not code, is the main risk for a free-only run.

**Facts (OpenRouter docs, read Dec 2026; re-check if in doubt)**
- Free models (as documented *today*, for context only; the harness never hardcodes these): **20 requests/minute**; per day **50** if you have bought under ~9 credits lifetime, **1,000** at ~9+ credits (the "$10 top-up"). The live counter is authoritative and may report other values
- Extra accounts or keys do **not** raise the limit (OpenRouter governs capacity globally). **We never create extra accounts or keys to get around limits.** The counter resets at **UTC midnight = 05:30 IST**
- `GET https://openrouter.ai/api/v1/key` (Bearer key) returns `free_model_daily_requests {used, limit, remaining}` for the current UTC day. It is the source of truth for our budget
- `openrouter/free` picks a **random** free model per request; it filters for tool calling when the request needs it but does not guarantee it. A `:free`-suffixed model id gives a **fixed** model. Free models are "usually not suitable for production use" and their prompts may be seen by providers: fine for a public OSS target, never use for private code

**Rules (nothing here hardcodes a provider limit; every number is read live or set in config)**
1. **Any provider Tirion supports is allowed, including free models.** Pick the model with `BASE_MODEL` and Tirion's `--build-provider-profile` / `--build-base-model` (there is no `--model` flag). Prefer a specific `:free` id over the random `openrouter/free` router for consistent tool-calling behaviour; log the actual `model` returned on each call
2. **The harness imposes no cap of its own.** The 50 and 1,000 figures above are documentation of what OpenRouter says *today*. Code and prompts must never branch on them. If the live counter says `limit: 10000`, Gulaam uses 10,000. The only limits that ever stop work are: the live `remaining` reaching what an item needs, an actual provider error (HTTP 429, Tirion exit `75`), the shift clock, or a ceiling the **user** sets on purpose (`DAILY_REQUEST_CAP`, unset by default)
3. **Quota source.** `QUOTA_SOURCE=openrouter-key` (default for OpenRouter) reads `free_model_daily_requests.remaining` live before every item; `static` uses `DAILY_REQUEST_CAP` as the budget; if both exist, the smaller wins. Other providers: `static` with a user-supplied cap, or `unlimited` (no pre-check, rely only on 429/75 backoff). The reset time is `QUOTA_RESET_AT_UTC` (OpenRouter: `00:00`, currently 05:30 IST), not a constant in code
4. **Everything is derived, with settings as overrides.**
   - `plannedItems` = cycles in the shift (`floor(SHIFT_DURATION_HOURS × 60 / CYCLE_INTERVAL_MINUTES)`) × items per cycle
   - `TIRION_MAX_MODEL_REQUESTS=auto`: `clamp(floor(remaining × QUOTA_SAFETY / (2 × plannedItems)), TIRION_CAP_MIN, TIRION_CAP_MAX)`; defaults min 10, max 60, safety 0.8, all configurable. A big quota gives big per-call caps; a small one gives small caps. A number set explicitly always wins
   - `MAX_ITEMS_PER_CYCLE=auto`: raised above 1 only when the budget affords more items than there are cycles, never beyond what `MAX_PARALLEL_ITEMS` (default 1) allows
   - `cost = 2 × cap + (PR body LLM ? 1 : 0)`; `affordableItems = floor(remaining × QUOTA_SAFETY / cost)`
5. **Spend discipline.** Before each item check `remaining ≥ cost`. If not, don't start it: log `[QUOTA] …`, keep the shift alive (heartbeat, rescans, report), and wait for `QUOTA_RESET_AT_UTC` if the shift clock allows, then continue. Re-read the counter after every Tirion call, so a mid-run limit change is respected in either direction
6. **Preflight** blocks only if `affordableItems < MIN_ITEMS_TO_START` (default 1) or a tool is missing. It **warns** if `affordableItems < WARN_MIN_ITEMS` (default 6, configurable): the hackathon rule is a 6-hour unattended run with a log, not a number of items, so a small budget still qualifies on time but does less work. The report states the quota honestly
7. **`PR_BODY_LLM=auto`**: use the Omega LLM call for the PR body when `remaining` after reserving every planned item's Tirion cost still covers it; otherwise the deterministic template. Not tied to any fixed threshold
8. **Development shares the account's quota with the shift** unless the services differ; extra OpenRouter keys do not separate budgets, and we never create extra accounts or keys to bypass limits. Use `DEV_SERVICE` / `DEV_BASE_MODEL` for a different provider or a local model when the shared quota is too small for both. The supervisor reads the live remaining quota before each Tirion round, sets the round's `--max-model-requests` from it (same clamp), and if it can't afford even the minimum, waits for the reset (if the clock gates allow) or writes `BLOCKED.md`/`HANDOVER.md`. **It never hand-writes code to compensate**
9. Deterministic work uses zero LLM calls (Sonar/GitHub REST, git, Vitest, Stryker, parsing, report)
10. **Pacing and backoff:** `MIN_CALL_INTERVAL_MS` defaults to `0` (no assumed rate limit); set it only if your provider needs it. React to real signals: Tirion exit `75` → 30 s / 60 s / 120 s, max 3, then defer; HTTP 429 handled by Omega's retrying provider (honour `X-RateLimit-Reset` when present). Wrap the physical provider with `withCallBudget` (from `@future-agi/omega-core/testing`) **before** `createRetryingModelProvider`; the reverse order throws at construction. The `withCallBudget` count is a safety net sized from the same derived budget, never a fixed number

**Be honest in the README and the report:** state which model and quota tier the run used and what it limited.

---

## 5. Architecture

### Roles (four named Omega agents handing work along)
```text
[Omega durable loop: one cycle every 30 min for 6.5 h, heartbeat log every 5 min]
        │
 1. SCOUT        (deterministic) Sonar: uncovered files ranked by uncovered lines × complexity, plus open Sonar issues
        │         on each file. Skips quarantined files (omega-memory). → queue item with uncovered lines + issues
        ▼
 2. TESTFORGE    (Tirion worker) clean tree → branch gulaam/harden-<slug> → headless Tirion writes tests
        │         and fixes the listed Sonar issues in the file under test. → TESTS_WRITTEN
        ▼
 3. MUTATIONJUDGE(deterministic) Vitest, then file-scoped Stryker. Kill-rate ≥ MIN_MUTATION_SCORE or send
        │         surviving mutants back to TestForge once; second failure → revert + QUARANTINE. → MUTATION_VERIFIED
        ▼
 4. GATEKEEPER   (deterministic + one short LLM step) commit, push, draft PR (PR body summarises killed
                   mutants, coverage delta, Tirion session id); **runs the SonarQube scanner itself** on the PR
                   branch (`@sonar/scan` via `npx`, args array, with the vitest lcov and `sonar.pullrequest.*`),
                   waits for the analysis task (`/api/ce/task`), then reads the PR gate AND requires 0 new issues.
                   OK → SONAR_VERIFIED → **merge the PR into our fork's `main`** → MERGED (and re-scan `main`). ERROR → REFUSED: PR stays draft with `needs-human`, reported plainly.
```
Stages per item: `QUEUED → BRANCH_READY → TESTS_WRITTEN → MUTATION_VERIFIED → PR_SYNCED → SONAR_VERIFIED → MERGED`; terminal `QUARANTINED` (tests untrustworthy) or `REFUSED` (Sonar said no). Merging only into our fork's `main`, never upstream.

### Crash safety (two layers, deliberately simple)
- **Workflow state** lives in Omega's own checkpointer: `createWorkflowCheckpointer({ store: FileWorkflowRunStore, durability: "sync" })` under `runs/omega/`, one thread per item. Follow cookbook recipes 39 (crash-safe workflow), 41 (nightly scheduled agent), 46 (planner/solver/verifier), 52 (supervise CLI sub-agents). Read the installed types before using any API.
- **External side effects** (push, PR create, PR comment, commit) go through `runs/effects.jsonl`, an append-only journal checked by deterministic key (`${itemId}:push:${branch}` etc.). A killed process that already pushed will not push or open a second PR.
- **Item ledger** (`runs/items/<id>.json`, atomic temp+rename) is a small derived record used only by the report and `--demo`; it is never the resume source of truth.
- **Clean-tree recovery** before each item: discard half-done changes from a crash on a non-committed branch.

### Run integrity (anti-"faked log")
`runs/shift-manifest.json` records start/end time, pid, hostname hash, Node version, Gulaam git SHA, config (secrets redacted), restart count, and SHA-256 of `night-shift.log` at the end. The logger only appends. Heartbeat lines (`[HEARTBEAT] cycle=4 next=02:44 budget=612/800`) make idle waits visible and honest.

---

## 6. Repository structure

```text
Gulaam/
├── CLAUDE.md  plan.md  README.md  LICENSE  .env.example  .gitignore
├── package.json  tsconfig.json  vitest.config.ts  sonar-project.properties
├── .github/workflows/ci.yml            # typecheck, tests+coverage, secret/@omega grep, Sonar scan
├── tasks/                              # task board + AUTOPILOT.md (agents work from here)
├── docs/                               # BUILD_LOG.md (Tirion rounds), submission-drafts.md
├── .build/                             # raw Tirion result files (gitignored)
├── fixtures/demo-target/               # tiny real TS+Vitest target for `npm run demo`
├── scripts/pull-the-plug.sh
├── src/
│   ├── index.ts  config.ts  types.ts  preflight.ts
│   ├── logging/shiftLogger.ts  logging/manifest.ts
│   ├── state/itemLedger.ts  effectsJournal.ts  quarantineMemory.ts
│   ├── integrations/sonarClient.ts  githubClient.ts  tirionWorker.ts  mutationRunner.ts  models.ts
│   ├── workflow/shiftWorkflow.ts  loop.ts
│   └── report/morningReport.ts
├── tests/                              # unit + integration (fake tirion binary, fake Sonar/GitHub)
└── runs/                               # night-shift.log, shift-manifest.json, effects.jsonl, morning-report.{md,html}
```

---

## 7. Timeline (compressed; hard gates in bold)

| When (IST) | Work |
|---|---|
| **Now → Dec 22 morning** | T00 Part A: you supply credentials; autopilot installs/configures Tirion and Omega itself (`tasks/AUTOPILOT.md` Bootstrap). T00 Part B (Claude Code): target fork, Sonar on target. T01: scaffold + CI + Sonar gate green. The build can run unattended under `tasks/AUTOPILOT.md` (Claude Code supervises, Tirion builds) once the pre-sleep checklist is done. |
| Dec 22 day | T02–T07 via Tirion, one PR each. Merge only when CI + Sonar are green. |
| Dec 22 late afternoon | T08 (CLI/loop/demo mode), T09 (report). |
| **Gate: T10 green** | T10 pull-the-plug passes on `--demo` and on the real target. Daytime build: by **Dec 22 ~20:00**. Overnight build: by **Dec 23 ~08:00**, so preflight and the start fit before the 10:00 cutoff. If not green, cut features, don't slip. |
| **Start the real shift as soon as T09 + T10 are green** | T12: `npm run preflight` then start. Ideal: Dec 22 evening/night (ends ≈ 04:30 and leaves a full day for the demo). |
| **ABSOLUTE LATEST START: Dec 23, 10:00 IST** | A 10:00 start ends 16:30, leaving ~7.5 h for log commit, video, posts and submission. Later than that is too risky. If the first attempt dies, a second full run must also start by this time. |
| Dec 23 morning–afternoon | Commit `runs/`, README (T11), demo video (≤ 3 min), social posts, feedback form. |
| **Submit by Dec 23, 21:00 IST** (3 h of slack) | Deadline is 23:59; do not use the slack for features. Even in the worst case (10:00 start) the shift ends 16:30, then log commit, demo and submission fit before 21:00. |

**Demo outline (≤ 3:00):** 0:00 what/why (15 s) → Tirion building Gulaam + Sonar PR history with an issue found and fixed (35 s) → `npm run demo`: real pipeline, `kill -9` mid-item, restart, "skipped (checkpoint)", zero duplicates (60 s) → the real 6.5 h log with timestamps + PRs + green Sonar gate (35 s) → Morning Report walkthrough, quarantine section (35 s).

---

## 8. Scope decisions

**In:** coverage hardening of `main` backlog, merged into the fork only after Sonar passes; mutation verification; Sonar gate + new-issues check; quarantine memory; Morning Report; `--demo` mode; preflight; manifest.
**Cut for now:** reviewing/hardening *existing open PRs*, PR seeding, Ollama fallback switching inside the loop, `status` command, LLM morning narrative, GitHub review comments. See `tasks/S1-stretch-pr-review.md` — only if everything else is done and the shift is already running.

---

## 9. Environment variables (`.env.example`)

```bash
# Model used by Tirion (any provider, free models allowed; see §4). Names as in `tirion providers list`
TIRION_PROVIDER_PROFILE=
TIRION_BASE_MODEL=                # prefer a specific ":free" id over the random "openrouter/free"
TIRION_MAX_MODEL_REQUESTS=auto    # auto (derived from live quota) or an explicit number
TIRION_CAP_MIN=10                 # clamp for auto
TIRION_CAP_MAX=60
TIRION_TIMEOUT_SECONDS=300

# Quota (the harness imposes no provider limit of its own; see plan.md §4)
QUOTA_SOURCE=openrouter-key       # openrouter-key (live) | static | unlimited
DAILY_REQUEST_CAP=                # optional user ceiling; empty = none. Used as the budget when QUOTA_SOURCE=static
QUOTA_RESET_AT_UTC=00:00          # when the provider's daily counter resets (OpenRouter: 00:00 UTC)
QUOTA_SAFETY=0.8
MIN_ITEMS_TO_START=1
WARN_MIN_ITEMS=6
PR_BODY_LLM=auto                  # auto | on | off

# Omega model for the short PR-body step
OPENROUTER_API_KEY=your-key-here
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OMEGA_MODEL=openrouter:openrouter/free

# SonarQube Cloud (target project analysis and Quality Gate polling)
SONAR_TOKEN=your-sonarqube-cloud-token
SONAR_HOST_URL=https://sonarcloud.io
SONAR_TARGET_PROJECT_KEY=your-org_gulaam-target
SONAR_TARGET_ORG=your-org

# Target repository
TARGET_REPO_PATH=/absolute/path/to/gulaam-target
TARGET_GITHUB_REPO=your-github-user/gulaam-target     # OUR fork; every write goes here
TARGET_UPSTREAM=Comfy-Org/comfy-typescript-sdk        # never write here; used as a refusal guard
TARGET_BASE_BRANCH=main
TARGET_EXCLUDE_GLOBS=                                 # comma-separated generated files to skip (set in T00)
RUN_MODE=real            # real | local (local = demo; no push/PR/Sonar on the target)

# Shift pacing & guardrails
SHIFT_DURATION_HOURS=6.5
CYCLE_INTERVAL_MINUTES=30
MAX_ITEMS_PER_CYCLE=auto          # auto or a number
MAX_PARALLEL_ITEMS=1
HEARTBEAT_MINUTES=5
MIN_MUTATION_SCORE=70
MIN_CALL_INTERVAL_MS=0            # set only if your provider needs pacing
```
