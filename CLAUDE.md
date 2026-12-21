# CLAUDE.md — Project Instructions for Gulaam

> **Dual-Agent Note:** This file is read automatically by **Tirion** (primary builder for the Night Shift hackathon) and **Claude Code** (optional secondary helper). Follow every rule here strictly. See `plan.md` for full architecture and milestone details.

## 1. Project Identity & Mission

- **Project Name:** `Gulaam` (meaning "beautiful and intelligent" in the author's local language — never rename it).
- **What Gulaam Does:** An autonomous overnight AI agent crew built on **Omega** (Future AGI) that reads **SonarQube Cloud** coverage gaps and open GitHub PRs on a target repository, dispatches headless **Tirion** (`tirion --prompt`) to write targeted unit tests, validates those tests via real **Stryker mutation testing**, gates merges/PR reviews on the **SonarQube Cloud Quality Gate**, remembers failing patterns in **Omega Memory**, and outputs an honest Morning Shift Report (`runs/morning-report.html` + `runs/morning-report.md`).
- **Hackathon Rules (Hard Constraints):**
  1. Primary code authoring must be done with **Tirion**; if Claude Code assists on any step, note it transparently in `README.md`.
  2. Agents MUST run on `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`. **NEVER** install any package from the `@omega/*` npm scope.
  3. All code in `gulaam` must pass **SonarQube Cloud's default Quality Gate** on `main`. Never weaken Sonar rules, never suppress warnings lazily, and never commit secrets or `.env`.
  4. Must support unattended 6+ hour execution with real ISO-8601 logs in `runs/night-shift.log` and survive `SIGKILL` mid-task without repeating finished steps or creating duplicate PRs.

## 2. Tech Stack & Runtime Requirements

- **Runtime:** Node.js `>= 22.18` (ESM, `"type": "module"`), strict TypeScript.
- **Agent Framework:** `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`.
  - Reference official Omega cookbook patterns: `39-crash-safe-workflow`, `41-nightly-scheduled-agent`, `46-planner-solver-verifier-team`, `52-supervise-cli-subagents`.
- **LLM API:** OpenRouter Free Models Router (`https://openrouter.ai/api/v1`, model `openrouter/free`, Omega provider string `openrouter:openrouter/free`, auth via `OPENROUTER_API_KEY`).
- **Coding Worker:** Headless Tirion CLI invoked as a supervised child process against `TARGET_REPO_PATH`.
- **Testing & Quality:** `vitest` (for both `gulaam` and target repo), `@stryker-mutator/core` + `@stryker-mutator/vitest-runner` (on target repo), SonarQube Cloud REST API (`https://sonarcloud.io/api/...`), GitHub CLI (`gh`).

## 3. Commands

```bash
npm run build        # Compile TypeScript (tsc)
npm run typecheck    # Strict type check without emit
npm test             # Run Gulaam's own Vitest suite with coverage
npm run start        # Run durable overnight shift (reads .env)
npm run start:once   # Process a single item end-to-end (for smoke testing)
npm run report       # Regenerate runs/morning-report.md and .html from checkpoints
```

Always run `npm run typecheck && npm test` before considering any code change complete.

## 4. Architecture & Code Rules

### 4.1 Keep Deterministic Work Out of LLMs (`openrouter/free` Quota Protection)
- `openrouter/free` is rate-limited to **20 RPM** (and **50 RPD** on unfunded accounts / **1,000 RPD** with $10+ lifetime credits).
- **Rule:** Never burn LLM calls on REST API calls, git commands, test execution, mutant JSON parsing, or HTML templating. Implement Scout, MutationJudge, git/PR ops, and HTML report generation as deterministic Omega `toolStep`s.
- Use `openrouter/free` **only** for:
  1. Headless `tirion --prompt` invocations in `src/integrations/tirionWorker.ts`.
  2. Concise PR review commentary and executive morning narrative in Omega `agentStep`s (with a deterministic template fallback if rate-limited).
- Always wrap the Omega model provider with `withCallBudget` **before** `createRetryingModelProvider`.
- Implement exponential backoff on HTTP `429` and Tirion exit code `75` (transient provider error). Enforce `MIN_CALL_INTERVAL_MS` pacing between calls.

### 4.2 Headless Tirion Invocation Standard
In `src/integrations/tirionWorker.ts`, always spawn Tirion non-interactively with explicit arguments (no shell string interpolation — use `spawn('tirion', [...args])` to prevent command injection and satisfy SonarQube security rules):

```text
tirion
  --cd <TARGET_REPO_PATH>
  --prompt <promptText>
  --prompt-permission-mode fail-on-ask
  --format result-json
  --timeout <TIRION_TIMEOUT_SECONDS>
```

- Pass `stdin: 'ignore'` and `GIT_TERMINAL_PROMPT: '0'` in child process env so overnight runs can **never** hang waiting for input.
- Parse JSON from stdout (`final_text`, `outcome`, `session_id`, `usage`) and log stderr diagnostics cleanly.
- Treat exit code `75` as retryable with backoff; treat `143` (timeout/signal) and `1` (`permission_fail` / error) as failed attempts that trigger rollback/quarantine after retry exhaustion.

### 4.3 Crash Safety & Idempotency (Pull-the-Plug Contract)
- **Workflow Stages (strictly ordered per item):**
  `QUEUED -> BRANCH_READY -> TESTS_WRITTEN -> MUTATION_VERIFIED -> PR_SYNCED -> SONAR_VERIFIED` (or terminal `QUARANTINED`).
- **Atomic Persistence:** In `src/state/checkpointStore.ts`, never overwrite checkpoint JSON directly. Always write to `<path>.tmp.<pid>` and atomically `renameSync` to `<path>`.
- **Resume Semantics:** On startup, load existing checkpoints from `runs/checkpoints/`. Skip any item in `SONAR_VERIFIED` or `QUARANTINED` (log `skipped (checkpoint)`). For any in-progress item, resume strictly from the next unfinished stage without repeating completed Tirion calls or git commits.
- **Side-Effect Idempotency:** Before `git push`, `gh pr create`, or `gh pr comment`, check `runs/effects.jsonl` via `src/state/effectsJournal.ts` using deterministic keys (`${itemId}:push:${branch}`, `${itemId}:pr-create:${branch}`, `${itemId}:pr-comment:${prNumber}`). If recorded, skip and log `effect_already_applied`.
- **Clean Git Recovery:** Before starting any new item, ensure `TARGET_REPO_PATH` has no leftover dirty working tree from an earlier crash.

### 4.4 Mutation Verification & Omega Memory Quarantine
- After `tirion --prompt` writes tests, run Vitest first (fast fail), then file-scoped Stryker (`npx stryker run -m "<relativeFile>" --reporters json`).
- Reject any test change whose mutation kill-rate is below `MIN_MUTATION_SCORE` (default `70`).
- Allow **at most 1 retry** per item by passing the concrete surviving mutants (line number, mutator name, original vs mutated snippet) back into `tirion --prompt`.
- If the retry still fails tests or mutation threshold, revert all changes on the target repo, store a structured failure record in `@future-agi/omega-memory` via `src/state/quarantineMemory.ts`, and mark the item `QUARANTINED` so subsequent overnight cycles skip it.

### 4.5 SonarQube Cloud Clean Code Standards (For `gulaam` Itself)
SonarQube Cloud gates `main` on every push. Write code that passes on the first scan:
- Keep cognitive complexity per function low (`<= 12`); decompose large orchestrators into small, focused helper functions.
- Zero unused variables, zero dead code, zero `console.log` clutter (route all logs through `src/logging/shiftLogger.ts`).
- Zero hardcoded tokens, passwords, or API keys — even in tests (use dummy placeholders like `test-token-placeholder` or env fixtures).
- Use `child_process.spawn` / `execFile` with argument arrays rather than `exec` shell strings (avoids SonarQube command-injection hotspots).
- Validate external API JSON responses (SonarQube, GitHub, Tirion, Stryker) defensively; never swallow errors with empty `catch {}` blocks.
- Keep unit test coverage on `src/` high (`>= 80%` on core state/parser/report modules).

### 4.6 Logging & Morning Report Requirements
- Every lifecycle event appends one readable ISO-8601 line to `runs/night-shift.log`:
  `2026-12-23T02:14:05+05:30 [STAGE] item=<id> <concise human-readable event>`
- `runs/morning-report.html` must be a **self-contained single HTML file** (inline CSS, zero external CDN dependencies) showing:
  1. Shift duration, cycle count, coverage delta, and mutation kill-rate summary.
  2. PRs reviewed/hardened and draft PRs opened (with clickable GitHub URLs + SonarQube status badges).
  3. **Refused to Merge / Quarantined** table explaining every rollback, surviving mutant, or SonarQube failure honestly.
  4. **Crash Resilience** summary (restarts detected, steps skipped via checkpoint, `0` duplicate effects).
  5. **Tirion & OpenRouter Efficiency** (invocations, retries, durations, usage metadata).

## 5. Git & Commit Conventions

- Keep commits small, logical, and imperative (under 72 chars), e.g., `feat(state): add atomic checkpoint store and effects journal`.
- Never commit `.env`, `node_modules/`, temporary `.tmp` files, or real API tokens.
- Commit `runs/night-shift.log`, `runs/morning-report.md`, and `runs/morning-report.html` only after verifying zero secrets leaked into logs.

## 6. First-Step Execution Protocol When Building

When asked to build Gulaam from scratch, follow this exact sequence:
1. Read `plan.md` completely and inspect installed versions of `node`, `tirion`, `omega`, and `gh`.
2. Scaffold `package.json`, `tsconfig.json`, `vitest.config.ts`, `sonar-project.properties`, `.env.example`, `.gitignore`, and `LICENSE`.
3. Build and unit-test the state/logging layer (`shiftLogger`, `checkpointStore`, `effectsJournal`, `quarantineMemory`) first.
4. Build integrations (`sonarClient`, `githubClient`, `tirionWorker`, `mutationRunner`, `openRouterProvider`).
5. Wire the Omega workflow (`shiftWorkflow.ts`), durable runner (`index.ts`), and `morningReport.ts`.
6. Run `npm run typecheck && npm test` and verify a clean end-to-end `--once` smoke run + `kill -9` resume test before declaring readiness.
