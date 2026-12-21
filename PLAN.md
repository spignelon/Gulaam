# PLAN.md — Gulaam (Night Shift Hackathon Master Build Plan)

> **Project Name:** **Gulaam** *(in the author's local language, meaning "beautiful and intelligent" — note included in README for clarity)*
> **Hackathon:** WeMakeDevs Night Shift (Sponsored by **Sonar** and **Future AGI**)
> **Submission Deadline:** Wednesday, December 23, 2026 — 11:59 PM IST
> **Core Concept:** An autonomous overnight team of AI agents that hardens open pull requests and low-coverage files using **Omega** orchestration, headless **Tirion** test generation, real **mutation testing** (Stryker), and **SonarQube Cloud** Quality Gate verification.

---

## 1. Hackathon Compliance & Scoring Checklist (100 Points)

Every architectural decision below maps directly to the Night Shift rubric:

| Requirement / Criterion | Weight | How Gulaam Satisfies It |
|---|---|---|
| **Built with Tirion + SonarQube Cloud** | 25 pts (Sonar) | Primary repo `gulaam` built iteratively inside Tirion; public GitHub repo connected to SonarQube Cloud with **default Quality Gate passing on `main`** (never weakened). Real issues found and fixed in commit history. |
| **Multi-Agent Crash-Safe Omega Runtime** | 25 pts (Future AGI) | Built on `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. Uses `defineWorkflow` + `AgentWorkflowRunner` with atomic checkpoints (`runs/checkpoints/`), `runs/effects.jsonl` idempotency guard, `@future-agi/omega-memory` quarantine store, and `6h 30m+` continuous unattended run logged in `runs/night-shift.log`. |
| **Tirion + Omega + SonarQube Synergy ("Best" Tier)** | 20 pts (Tie-breaker) | SonarQube Cloud API supplies the prioritized work queue -> Omega dispatches each edit to headless `tirion --prompt` -> Stryker verifies mutation kill-rate -> SonarQube Cloud PR Quality Gate blocks anything red before marking `DONE`. |
| **Would a Real Team Leave This Running?** | 20 pts (WeMakeDevs) | Solves the #1 reason engineers distrust AI tests (shallow assertions that inflate line coverage without catching bugs) via real mutation testing, hard timeouts, automatic rollback, and honest failure reporting. |
| **Demo Video (<= 3 min)** | 10 pts (WeMakeDevs) | Shows Tirion building/patching, green SonarQube dashboard, live `kill -9` pull-the-plug recovery, real 6+ hour `runs/night-shift.log`, GitHub PRs on target repo, and Morning Report. |
| **Bonus: Best Morning Report** | AirPods 5 / member | Generates `runs/morning-report.html` + `runs/morning-report.md` with coverage delta, mutants killed, PR links, crash resilience metrics, and an explicit **"Refused to Merge / Quarantined"** section. |
| **Bonus: Social Post + HomeView Draw** | Keychron + HomeView | Star `future-agi/omega` on GitHub; post demo + Morning Report on X (`@SonarSource`, `@FutureAGI_`, `@WeMakeDevs`) and LinkedIn before deadline. |

---

## 2. Two-Repository Topology

Keep the agent engine completely separate from the codebase it mutates overnight:

1. **Repo A — `gulaam` (Your Hackathon Submission Repo)**
   * Public GitHub repo with MIT `LICENSE`, `README.md`, `.env.example`, and no committed secrets.
   * Connected to SonarQube Cloud (`main` branch must pass the default Quality Gate).
   * Contains the TypeScript Omega agent crew, `CLAUDE.md`, `plan.md`, and committed `runs/` artifacts (`night-shift.log`, `morning-report.html`, `morning-report.md`, sanitized checkpoints).
2. **Repo B — `gulaam-target` (Target Codebase Fork)**
   * Fork of a fast, zero-database open-source TypeScript + Vitest repository (recommended: `Comfy-Org/comfy-typescript-sdk` or `llbbl/uncov`, 25–60 source files, tests finish in under 3s).
   * Connected to SonarQube Cloud with a baseline scan run on `main`.
   * Install `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` on the fork and confirm a single-file run works locally (`npx stryker run -m "src/<file>.ts"`).
   * Seed **2–3 realistic open PRs** before the shift (new utility/validator functions with missing tests or subtle edge cases) so Gulaam handles **both** open PR reviews/hardening and `main` coverage backlog.

---

## 3. Model & API Strategy (`openrouter/free`)

Both **Tirion** and **Omega** use OpenRouter's Free Models Router:

* **Endpoint:** `https://openrouter.ai/api/v1`
* **Model ID:** `openrouter/free` (automatically routes to free models supporting tool calling & structured output, up to 200k context)
* **Omega Provider String:** `openrouter:openrouter/free` (reads `OPENROUTER_API_KEY`)
* **Tirion Provider Config:** OpenRouter profile pointing to `OPENROUTER_API_KEY`, default model `openrouter/free`

### Critical Rate-Limit Engineering (Must Implement!)
OpenRouter enforces strict limits on free endpoints:
* **20 RPM** globally across the account.
* **50 RPD** if account has less than $10 lifetime credits purchased (**1,000 RPD** if $10+ lifetime credits purchased).
* Upstream free providers also return transient HTTP `429` or provider disconnects (Tirion exit code `75`).

**To guarantee Gulaam survives a 6.5-hour unattended run without exhausting quota:**
1. **Zero LLM calls for deterministic steps:** Scout (SonarQube/GitHub REST APIs), git branch management, Vitest, Stryker execution, mutant parsing, and HTML report rendering are pure TypeScript Omega `toolStep`s.
2. **Use LLM calls only where intelligence is required:**
   * `TestForge` via headless `tirion --prompt` (1 call per queued item, max 1 retry for surviving mutants).
   * `Handover` / `PR Review` synthesis via Omega `agentStep` (concise structured review comment + morning shift summary).
3. **Request pacing & backoff:**
   * Enforce a configurable minimum delay between LLM/Tirion calls (`MIN_CALL_INTERVAL_MS=15000`) and cycle cadence (`CYCLE_INTERVAL_MINUTES=25`, targeting 12–15 items over ~6.5 hours).
   * Wrap Omega's model provider with `withCallBudget` **before** `createRetryingModelProvider` (Omega core requirement).
   * On HTTP `429` or Tirion exit code `75`, back off exponentially (`30s -> 60s -> 120s`, max 3 attempts) before deferring the item to the next cycle.
4. **Optional Safety Net:** Support `FALLBACK_OLLAMA_MODEL` in `.env` (e.g., local Ollama model) so if OpenRouter hits a daily cap at 4 AM, Gulaam logs the switch and finishes the shift cleanly instead of stalling.

---

## 4. System Architecture (4-Agent Omega Pipeline)

### Pipeline Overview
```text
[Omega Durable Scheduler: every 25-30 min for 6.5+ hours]
        │
        ▼
1. SCOUT (Omega toolStep + SonarQube Cloud API + GitHub CLI/API)
   ├─ Fetches open PRs failing SonarQube "New Code" coverage or lacking tests
   ├─ Fetches top uncovered, high-cognitive-complexity files on `main`
   ├─ Filters out files quarantined in @future-agi/omega-memory
   └─ Persists prioritized queue to runs/checkpoints/queue.json
        │
        ▼
2. TESTFORGE (Omega supervised worker -> headless `tirion --prompt`)
   ├─ Checks out PR branch or creates `gulaam/harden-<slug>` branch
   ├─ Runs:
   │    tirion --cd <TARGET_REPO_PATH> \
   │      --prompt "<targeted task + uncovered line numbers + PR diff>" \
   │      --prompt-permission-mode fail-on-ask \
   │      --format result-json \
   │      --timeout 300
   ├─ Parses JSON output (`final_text`, `outcome`, `session_id`, `usage`)
   └─ Saves checkpoint: TESTS_WRITTEN
        │
        ▼
3. MUTATION JUDGE (Omega toolStep + Vitest + Stryker + Omega Memory)
   ├─ Runs `npx vitest run` (fast unit check)
   ├─ Runs file-scoped `npx stryker run -m "<file>" --reporters json`
   ├─ Computes mutation kill-rate = killed / (killed + survived + timeout)
   ├─ If tests fail OR kill-rate < 70%:
   │    ├─ Attempt 1/1: extracts surviving mutants (file, line, mutator, replacement)
   │    │  and feeds them back to `tirion --prompt` for targeted assertion hardening
   │    └─ If still failing after retry:
   │       ├─ Reverts target repo working tree cleanly
   │       ├─ Stores failure reason in @future-agi/omega-memory (quarantine)
   │       └─ Marks item QUARANTINED (honestly reported in Morning Report)
   └─ Else saves checkpoint: MUTATION_VERIFIED
        │
        ▼
4. GATEKEEPER & HANDOVER (Omega toolStep + agentStep + GitHub + SonarQube)
   ├─ Checks append-only `runs/effects.jsonl` idempotency key before any external write
   ├─ Pushes branch / opens draft PR (or pushes & posts structured review on open PR)
   ├─ Records effect key in `runs/effects.jsonl`
   ├─ Polls SonarQube Cloud `/api/qualitygates/project_status`
   │    ├─ Gate OK -> marks item SONAR_VERIFIED
   │    └─ Gate ERROR -> adds `needs-human` label / reverts or flags in report
   └─ At shift end (or after every cycle), regenerates:
        ├─ `runs/morning-report.md`
        └─ `runs/morning-report.html`
```

### Crash-Safe State Machine (Per Queue Item)
Reference Omega Cookbook recipes `39-crash-safe-workflow`, `41-nightly-scheduled-agent`, `46-planner-solver-verifier-team`, and `52-supervise-cli-subagents`:

```text
QUEUED
  -> BRANCH_READY        (branch checked out cleanly)
  -> TESTS_WRITTEN       (Tirion exited 0; diff + usage recorded)
  -> MUTATION_VERIFIED   (Vitest PASS + Stryker kill-rate >= MIN_MUTATION_SCORE)
  -> PR_SYNCED           (Git push + PR create/review logged in runs/effects.jsonl)
  -> SONAR_VERIFIED      (SonarQube Quality Gate == OK)

Terminal Failure Path:
  -> QUARANTINED         (reverted git changes + saved failure note in Omega Memory)
```

* **Atomic Checkpoint Rule:** Write state to `<file>.tmp` and `fs.renameSync` to `<file>.json` on every Omega `onEvent` transition so a `SIGKILL` mid-write never corrupts JSON.
* **Idempotency Rule:** Before `git push`, `gh pr create`, or `gh pr comment`, check `runs/effects.jsonl` for `{ itemId, action }`. If already present, skip the side effect and log `effect_already_applied`.

---

## 5. Repository Structure

```text
gulaam/
├── CLAUDE.md                        # Shared rules for Tirion & Claude Code
├── plan.md                          # This master plan
├── LICENSE                          # MIT License
├── README.md                        # Architecture, setup, pull-the-plug repro, tool disclosure
├── .env.example                     # All required env vars (no real keys)
├── .gitignore                       # Ignores .env, node_modules, dist, *.tmp
├── package.json                     # Node >= 22.18, ESM TypeScript scripts
├── tsconfig.json                    # Strict TypeScript config
├── vitest.config.ts                 # Unit tests for Gulaam itself (keeps SonarQube green!)
├── sonar-project.properties         # SonarQube Cloud config for Gulaam repo
├── src/
│   ├── index.ts                     # CLI entry: `start`, `once`, `report`, `status`
│   ├── config.ts                    # Validated env/CLI configuration loader
│   ├── types.ts                     # QueueItem, Stage, ShiftMetrics, MutantSummary, EffectRecord
│   ├── logging/
│   │   └── shiftLogger.ts           # ISO-8601 timestamped logger -> stdout + runs/night-shift.log
│   ├── state/
│   │   ├── checkpointStore.ts       # Atomic temp+rename JSON persistence in runs/checkpoints/
│   │   ├── effectsJournal.ts        # Append-only runs/effects.jsonl idempotency guard
│   │   └── quarantineMemory.ts      # @future-agi/omega-memory wrapper for quarantined files
│   ├── integrations/
│   │   ├── openRouterProvider.ts    # Omega OpenRouter provider (`openrouter:openrouter/free`) + budget + 429 retry
│   │   ├── sonarClient.ts           # SonarQube Cloud REST API (measures, issues, quality gate polling)
│   │   ├── githubClient.ts          # Non-interactive `gh` / git wrapper (`GIT_TERMINAL_PROMPT=0`)
│   │   ├── tirionWorker.ts          # Supervised headless `tirion --prompt` runner + exit-code 75 retry
│   │   └── mutationRunner.ts        # Vitest + file-scoped Stryker runner + surviving-mutant parser
│   ├── workflow/
│   │   └── shiftWorkflow.ts         # Omega `defineWorkflow` + `AgentWorkflowRunner` + 4-agent steps
│   └── report/
│       └── morningReport.ts         # Generates runs/morning-report.md + runs/morning-report.html
├── tests/
│   ├── checkpointStore.test.ts      # Tests atomic save/resume & skip-completed behavior
│   ├── effectsJournal.test.ts       # Tests duplicate PR/push prevention after crash
│   ├── mutationParser.test.ts       # Tests Stryker JSON parsing & kill-rate math
│   └── morningReport.test.ts        # Tests report generation including rollback sections
└── runs/
    ├── .gitkeep
    ├── checkpoints/                 # Persisted per-shift & per-item JSON state
    ├── effects.jsonl                # Idempotency log
    ├── night-shift.log              # Real 6+ hour unattended run log (committed before submit)
    ├── morning-report.md            # Markdown handover digest
    └── morning-report.html          # Visual one-page HTML dashboard (AirPods 5 bonus)
```

---

## 6. Implementation Phases & 48-Hour Execution Timeline

**Current Time:** Tuesday, Dec 22, 2026 (00:00 IST) | **Deadline:** Wednesday, Dec 23, 2026 (23:59 IST)

### Phase 0 — Tooling & Target Repo Setup (Tonight / Tue Morning — 45 mins)
1. Verify Node `>= 22.18` (`node -v`) and install Tirion + Omega CLI:
   ```bash
   curl -fsSL [https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh](https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh) | sh
   npm i -g @future-agi/omega
   ```
2. Configure Tirion with OpenRouter (`tirion auth login --setup` -> OpenRouter -> `OPENROUTER_API_KEY`, model `openrouter/free`) and connect SonarQube.
3. Fork target repo (`gulaam-target`), clone locally, connect to SonarQube Cloud, run baseline scan, install Stryker + Vitest runner, and open **2–3 realistic PRs** with uncovered code.
4. Create public GitHub repo `gulaam`, connect to SonarQube Cloud, add `plan.md` and `CLAUDE.md`, and run `tirion` inside `gulaam/`.

### Phase 1 — Core Foundation & State Layer (Tue Morning — 2 hours)
* Initialize Node/TS project with `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` (**never** `@omega/*`).
* Implement `config.ts`, `types.ts`, `shiftLogger.ts`, `checkpointStore.ts`, `effectsJournal.ts`, and `quarantineMemory.ts`.
* Write unit tests in `tests/` so `gulaam` itself starts with high coverage and a green SonarQube Quality Gate.

### Phase 2 — Integrations (Tue Midday — 3 hours)
* `sonarClient.ts`: Query `/api/measures/component_tree`, `/api/issues/search`, and `/api/qualitygates/project_status`.
* `githubClient.ts`: List open PRs, fetch PR diffs, checkout/create branches cleanly, reset dirty worktrees on startup, commit, push, open draft PRs, post PR reviews (all gated by `effectsJournal` and `GIT_TERMINAL_PROMPT=0`).
* `tirionWorker.ts`: Spawn headless `tirion --cd ... --prompt ... --prompt-permission-mode fail-on-ask --format result-json --timeout 300`, capture stdout JSON + stderr telemetry, handle exit codes `75` (retry) and `143` (timeout).
* `mutationRunner.ts`: Run Vitest + Stryker on target file, parse JSON report, extract top surviving mutants.

### Phase 3 — Omega Workflow & Morning Report (Tue Afternoon — 3 hours)
* `openRouterProvider.ts`: Wire Omega provider `openrouter:openrouter/free` with call budget + 429 retry backoff.
* `shiftWorkflow.ts`: Build `defineWorkflow` + `AgentWorkflowRunner` wiring Scout -> TestForge -> MutationJudge (with 1 surviving-mutant retry) -> Gatekeeper.
* `index.ts`: Add durable overnight loop (`--hours 6.5`, `--cycle-minutes 25`) plus single-item `--once` mode for fast testing.
* `morningReport.ts`: Build rich, scannable `runs/morning-report.html` (dark-mode shift dashboard with Shift Summary, Coverage Delta, PRs Rescued, **Refused to Merge / Quarantined**, Crash Resilience Stats, and Tirion Usage) + `runs/morning-report.md`.

### Phase 4 — Pull-the-Plug Verification & SonarQube Polish (Tue Evening — 1.5 hours)
1. Push `gulaam` to GitHub and verify SonarQube Cloud Quality Gate is **PASSED** on `main` (fix any code smells/bugs via Tirion).
2. Run a controlled 3-item test, wait until Item #1 reaches `SONAR_VERIFIED` and Item #2 enters `TESTS_WRITTEN` or `MUTATION_VERIFIED`, then run `kill -9 <pid>`.
3. Restart `npm run start` and confirm:
   * Item #1 logs `skipped (already completed in checkpoint)`.
   * Item #2 resumes without repeating finished steps or creating duplicate PRs.
   * Record this clean test for the demo video (keep it separate from the 6-hour unattended run!).

### Phase 5 — The Real 6.5+ Hour Unattended Shift (Tue Night -> Wed Morning)
1. Clear test checkpoints, confirm `gulaam-target` is clean, and launch in `tmux` with sleep inhibited:
   ```bash
   tmux new -s gulaam-shift
   systemd-inhibit --what=sleep npm run start -- --hours 6.5 --cycle-minutes 25
   # Detach: Ctrl+b then d. DO NOT TOUCH FOR AT LEAST 6 HOURS!
   ```
2. Wake up Wednesday morning, inspect `runs/night-shift.log`, `runs/morning-report.html`, and the real PRs/reviews on `gulaam-target`.
3. Commit `runs/` logs and report to `gulaam` (scrubbing any accidental tokens) and confirm SonarQube Cloud stays green.

### Phase 6 — Demo Video, Social Posts & Submission (Wed Afternoon -> Evening)
1. Record a tight **<= 3-minute** demo video:
   * `0:00–0:20` Intro to Gulaam + 4-agent diagram
   * `0:20–0:50` Tirion building/fixing code + green SonarQube Cloud dashboard on `main`
   * `0:50–1:45` Live `kill -9` pull-the-plug crash & resume with zero repeated work
   * `1:45–2:25` 6+ hour `runs/night-shift.log` timestamps + live hardened PRs on `gulaam-target`
   * `2:25–2:55` `runs/morning-report.html` walkthrough highlighting rollbacks & quarantines
2. Star `future-agi/omega` on GitHub (Apple HomeView draw).
3. Publish X (`@SonarSource`, `@FutureAGI_`, `@WeMakeDevs`) and LinkedIn posts with clip + Morning Report screenshot (Keychron bonus).
4. Submit repo URL, SonarQube Cloud link, demo video, social links, and honest Tirion/Omega feedback form on WeMakeDevs before **Wed Dec 23, 11:59 PM IST**.

---

## 7. Environment Variables (`.env.example`)

```bash
# OpenRouter (Free Models Router)
OPENROUTER_API_KEY=sk-or-v1-your-key-here
OPENROUTER_MODEL=openrouter/free
OPENROUTER_BASE_URL=[https://openrouter.ai/api/v1](https://openrouter.ai/api/v1)

# Optional local fallback if OpenRouter hits daily free cap
FALLBACK_OLLAMA_BASE_URL=[http://127.0.0.1:11434/v1](http://127.0.0.1:11434/v1)
FALLBACK_OLLAMA_MODEL=

# SonarQube Cloud (for target repository analysis & Quality Gate polling)
SONAR_TOKEN=your-sonarqube-cloud-token
SONAR_HOST_URL=[https://sonarcloud.io](https://sonarcloud.io)
SONAR_TARGET_PROJECT_KEY=your-org_gulaam-target
SONAR_TARGET_ORG=your-org

# Target Repository (cloned locally & authenticated with `gh`)
TARGET_REPO_PATH=/absolute/path/to/gulaam-target
TARGET_GITHUB_REPO=your-user/gulaam-target
TARGET_BASE_BRANCH=main

# Shift Pacing & Guardrails
SHIFT_DURATION_HOURS=6.5
CYCLE_INTERVAL_MINUTES=25
MAX_ITEMS_PER_CYCLE=2
MIN_MUTATION_SCORE=70
TIRION_TIMEOUT_SECONDS=300
MIN_CALL_INTERVAL_MS=15000
DRY_RUN=false
```
