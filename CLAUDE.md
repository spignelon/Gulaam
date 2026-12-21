# CLAUDE.md — Project Instructions for Gulaam

> This file is read by **Tirion** (the primary builder for the Night Shift hackathon) and **Claude Code** (supervisor of Tirion; see §1 rule 1 and `tasks/AUTOPILOT.md`). Follow every rule strictly. `plan.md` has the architecture, timeline and scoring map. `tasks/README.md` has the task workflow.

## 1. Identity & Hard Constraints

- **Project name:** `Gulaam` (the author's local-language word for "beautiful and intelligent" — never rename it).
- **What it does:** an overnight Omega agent crew that reads **SonarQube Cloud** coverage gaps and issues on a target repo, has headless **Tirion** write tests, proves them with **Stryker mutation testing**, opens a draft PR on our fork, and **merges it into the fork's `main` only after the SonarQube Cloud Quality Gate passes** (anything that fails stays unmerged and is reported), quarantines what it can't make trustworthy (`@future-agi/omega-memory`), and writes an honest Morning Report.
- **Hackathon rules (violating any can disqualify us):**
  1. **Tirion is the main tool and writes all of Gulaam's code.** Claude Code is the **supervisor**: it briefs and runs Tirion, reviews diffs, runs checks, feeds failures back, and does git/PR/merge and board bookkeeping (`tasks/AUTOPILOT.md`). Claude Code must **not** edit `src/`, `tests/`, `scripts/`, `fixtures/`, `.github/` or the README itself. If it ever hand-writes code, it says so in the PR and the README disclosure (see §5). Never present Claude-written work as Tirion-written.
  2. Agents run on `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. **NEVER** install anything from the `@omega/*` scope.
  3. The default SonarQube Cloud Quality Gate must pass on `main`. **Never** weaken the gate, rules, or exclusions to get green, and never lazily suppress findings.
  4. Unattended 6+ hour run, real ISO-8601 timestamps in `runs/night-shift.log`, survives `SIGKILL` with no repeated finished steps and no duplicate commits/branches/PRs.
  5. **Never fake, edit, backfill or "tidy" logs, manifests or reports.** Faked logs or staged demos disqualify the project. If something went wrong, the log must say so.
  6. No secrets or `.env` in git; no employer code or data.

## 2. Stack

- **Runtime:** Node.js `>= 22.18`, ESM (`"type": "module"`), strict TypeScript.
- **Agent framework:** `@future-agi/omega-core`, `-sdk`, `-memory` (all published at 1.9.0). **Read the installed `.d.ts` files and cookbook recipes before using any API; never guess.** Recipes: `39-crash-safe-workflow`, `41-nightly-scheduled-agent`, `46-planner-solver-verifier-team`, `52-supervise-cli-subagents`.
  - Verified in 1.9.0: `defineWorkflow`, `AgentWorkflowRunner`, `toolStep`, `agentStep`, `createWorkflowCheckpointer` (with `FileWorkflowRunStore`), `createRetryingModelProvider` from `@future-agi/omega-core`; `withCallBudget` from `@future-agi/omega-core/testing`.
- **Coding worker:** headless Tirion (`tirion --prompt …`) run as a supervised child process against `TARGET_REPO_PATH`.
- **Model:** Tirion uses any provider (free models allowed), chosen with `--build-provider-profile` / `--build-base-model` (there is **no** `--model` flag). Prefer a specific `:free` id over the random `openrouter/free` router. The short Omega PR-body step uses `OMEGA_MODEL` (template fallback when quota can't cover it). Quota rules are in `plan.md` §4: **the harness sets no provider limits of its own**. **Never create extra accounts or keys to bypass limits.**
- **Quality tooling:** `vitest`, `@stryker-mutator/core` + `@stryker-mutator/vitest-runner` (in the target), SonarQube Cloud REST API, the official SonarScanner for npm (`@sonar/scan`, run through `npx` with an argument array), GitHub CLI (`gh`).

## 3. Commands

```bash
npm run build         # tsc
npm run typecheck     # strict type check, no emit
npm test              # Gulaam's own Vitest suite with coverage (lcov for Sonar)
npm run preflight     # refuse to start a shift unless tools, auth, budget and target are OK
npm run start         # durable overnight shift (reads .env)
npm run start:once    # process one item end-to-end (smoke test)
npm run demo          # real pipeline on fixtures/demo-target in local mode (judge-reproducible)
npm run report        # regenerate runs/morning-report.{md,html} from saved state
bash scripts/pull-the-plug.sh   # automated kill -9 + resume assertions
```

Always run `npm run typecheck && npm test` before considering any change complete.

## 4. Architecture & Code Rules

### 4.1 Keep deterministic work out of LLMs
- Scout, git, Vitest, Stryker, mutant parsing, Sonar/GitHub REST, and report rendering are deterministic Omega `toolStep`s. **Zero LLM calls.**
- LLM use is limited to: (1) headless Tirion invocations, (2) one short Omega `agentStep` per item that writes the PR body/summary, with a deterministic template fallback when refused or rate-limited.
- Wrap the physical model provider with `withCallBudget` **before** `createRetryingModelProvider` (reverse order throws).
- **No hardcoded provider limits.** Budget math lives in `src/config.ts` and uses only live or configured values: `plannedItems` from the shift clock and cycle length; `TIRION_MAX_MODEL_REQUESTS=auto` = `clamp(floor(remaining × QUOTA_SAFETY / (2 × plannedItems)), TIRION_CAP_MIN, TIRION_CAP_MAX)` (an explicit number overrides); `cost = 2 × cap + (PR body LLM ? 1 : 0)`; `affordableItems = floor(remaining × QUOTA_SAFETY / cost)`. `remaining` is read live from `GET https://openrouter.ai/api/v1/key` (`free_model_daily_requests.remaining`) when `QUOTA_SOURCE=openrouter-key` (re-read after every Tirion call), else from the user's `DAILY_REQUEST_CAP` (`static`) or not checked (`unlimited`). Never branch on 50, 1,000 or any other provider number; if the key reports 10,000 requests, use them. Only live `remaining`, real provider errors, the shift clock and a user-set ceiling stop work. When `remaining < cost`, don't start the item: log `[QUOTA] …`, keep the shift alive, and wait for `QUOTA_RESET_AT_UTC` if the clock allows. `MIN_CALL_INTERVAL_MS` defaults to 0.

### 4.2 Headless Tirion invocation (verified flags)
In `src/integrations/tirionWorker.ts` always use `spawn('tirion', args)` with an argument array. Never build a shell string.

```text
tirion
  --cd <TARGET_REPO_PATH>
  --mode build
  --prompt <promptText>
  --prompt-permission-mode fail-on-ask
  --format result-json
  --result-file <runs/tirion/<itemId>-<attempt>.json>
  --timeout <TIRION_TIMEOUT_SECONDS>
  --max-model-requests <TIRION_MAX_MODEL_REQUESTS>
  [--build-provider-profile <p>] [--build-base-model <m>]
```
- `stdin: 'ignore'`, env `GIT_TERMINAL_PROMPT=0`, so a run can never wait for input. A hard wall-clock kill sits slightly above `--timeout`.
- Parse the result object: `final_text`, `outcome.status/reason`, `exit_classification` (`success`, `incomplete`, `failure`, `permission_fail`, `structured_output_invalid`, `budget_cap`, `connection_lost`, `cancelled`), `session_id`, `usage.session`. Validate defensively.
- Exit codes: `0` completed. `75` provider connection lost → check what already ran, then retry with backoff 30 s / 60 s / 120 s, max 3, then defer the item. `143` timeout/SIGTERM and `1` (failure, `permission_fail`, step limit, incomplete) → failed attempt. `2`/`3` are bugs in our invocation → fail loudly.
- Re-verify flags with `tirion --help` on first use; if reality differs, fix the code **and this file in the same PR**.

### 4.3 Crash safety & idempotency (pull-the-plug contract)
- **Workflow state** is in Omega's checkpointer (`createWorkflowCheckpointer`, file store under `runs/omega/`, `durability: "sync"`), one thread per item. This is the resume source of truth.
- **Stages:** `QUEUED → BRANCH_READY → TESTS_WRITTEN → MUTATION_VERIFIED → PR_SYNCED → SONAR_VERIFIED → MERGED`, or terminal `QUARANTINED` (tests couldn't be made trustworthy) or `REFUSED` (Sonar gate or new issues failed; PR left as draft with a `needs-human` label). Resume at the next unfinished stage; never redo a finished Tirion call or commit. Log `skipped (checkpoint)` for finished items.
- **Side effects** (`git commit`, `git push`, `gh pr create`, `gh pr comment`) go through `src/state/effectsJournal.ts` (`runs/effects.jsonl`, append-only, tolerant of a truncated last line) with keys like `${itemId}:push:${branch}`, `${itemId}:pr-create:${branch}`, `${itemId}:pr-comment:${prNumber}`. If a key exists, skip and log `effect_already_applied`. Also check the remote for an existing branch/PR before creating one.
- `runs/items/<id>.json` (written to `<path>.tmp.<pid>` then `renameSync`) is a derived record for the report, never the resume source.
- Before each item, recover a clean tree: discard uncommitted leftovers from a crash.

### 4.3b Target repo (fork of `Comfy-Org/comfy-typescript-sdk`)
- The target is our fork `gulaam-target`. **Never push to, open a PR on, comment on, or otherwise write to `Comfy-Org/*`.** On a fork `gh pr create` defaults to upstream, so every `gh` and `git push` write must pass `--repo "$TARGET_GITHUB_REPO"` (and `--base "$TARGET_BASE_BRANCH"`) explicitly.
- `githubClient` must refuse to start if `TARGET_GITHUB_REPO` equals `TARGET_UPSTREAM`, is not owned by the authenticated `gh` user, or the `origin` remote of `TARGET_REPO_PATH` doesn't match. Test this.
- Skip files matching `TARGET_EXCLUDE_GLOBS` (generated code) in Scout.
- Setting up the fork (T00 Part B) is done by Claude Code as supervisor. Writing Gulaam's own code stays with Tirion (§1 rule 1).

### 4.4 Mutation verification & quarantine
- After Tirion writes tests: run Vitest first (fast fail), then `npx stryker run -m "<relativeFile>" --reporters json` in the target (timeouts, no shell).
- Kill-rate = killed / (killed + survived + timeout). Reject below `MIN_MUTATION_SCORE` (default 70).
- At most **one** retry per item, passing concrete surviving mutants (line, mutator, original vs mutated) back to Tirion. Still failing → revert all target changes, store a structured record via `src/state/quarantineMemory.ts` (`@future-agi/omega-memory`), mark `QUARANTINED`, never retry it in later cycles.
- **Nothing is merged until SonarQube passes it** (this is the "Best" tier of the scored "work together" criterion). Gatekeeper **triggers the Sonar analysis itself** (the fork has no CI): run `@sonar/scan` in the target on the PR branch with the vitest lcov and `sonar.pullrequest.key/branch/base`, wait for the analysis task (`/api/ce/task`) to finish, then require the PR Quality Gate `OK` **and** zero new Sonar issues on the changed files. Only then does it mark the PR ready and merge it **into our fork's `main`** (`gh pr ready` + `gh pr merge --merge --repo "$TARGET_GITHUB_REPO"`, effects key `${itemId}:merge:${pr}`), then re-scan `main` so coverage deltas are real. Otherwise the item becomes `REFUSED`: PR stays draft, labelled `needs-human`, and the report says why. Never merge anywhere under `Comfy-Org/*`. `SONAR_TOKEN` comes from the environment only and is never logged.

### 4.5 SonarQube Cloud standards for Gulaam's own code
- Cognitive complexity per function `<= 12`; small focused helpers.
- No unused variables/dead code. No `console.log` — route everything through `src/logging/shiftLogger.ts`.
- No hardcoded tokens, even in tests (use `test-token-placeholder`).
- `spawn`/`execFile` with argument arrays only. No `exec` with interpolated strings.
- Validate every external JSON response (Sonar, GitHub, Tirion, Stryker). No empty `catch {}`.
- Coverage on `src/` new code `>= 80%`, which the default gate also needs.
- When Sonar flags something on a PR: fix it with Tirion in a **follow-up commit on the same PR** (this is scored evidence). Do not squash it away.

### 4.6 Logging, manifest & Morning Report
- Every lifecycle event: one ISO-8601 line with local offset in `runs/night-shift.log`: `2026-12-23T02:14:05+05:30 [STAGE] item=<id> <human-readable event>`. Append-only.
- Heartbeat line every `HEARTBEAT_MINUTES` while idle: `[HEARTBEAT] cycle=4 next=02:44 budget=612/800`.
- `runs/shift-manifest.json`: start/end, pid, Node version, Gulaam git SHA, redacted config, restart count, SHA-256 of the final log.
- `runs/morning-report.html` is **one self-contained file** (inline CSS, no CDN, all dynamic text HTML-escaped) with: shift summary (duration, cycles, coverage delta, mutation kill-rate); PRs opened with links and Sonar status; **Refused to Merge / Quarantined** (every revert, surviving mutant, gate failure, plainly); crash resilience (restarts, steps skipped via checkpoint, duplicate effects = 0); Tirion/model efficiency (invocations, retries, durations, usage). If nothing was refused, say so explicitly. Also write `runs/morning-report.md`.

## 5. Git, PRs & Disclosure

- Small imperative commits (< 72 chars): `feat(state): add effects journal`.
- One task = one branch (`task/NN-slug`) = one PR. **Merge with a merge commit (`gh pr merge --merge`), not squash**, so Sonar-fix commits stay visible.
- Every PR body ends with these lines (they feed the README disclosure):
  ```
  Built-with: Tirion          # add "; Claude Code hand-fix: <what and why>" if Claude wrote anything
  Supervised-by: Claude Code
  Tirion-session: <session_id from result-json>
  ```
- Append every Tirion build round to `docs/BUILD_LOG.md` (task, round, session id, usage, reviewer feedback, Sonar findings and fixes). It is evidence of how central Tirion was and feeds the feedback form.
- When the user starts an unattended session, follow `tasks/AUTOPILOT.md` exactly, including its authorization limits and the hands-off rule during the real shift.
- Never commit `.env`, `node_modules/`, `*.tmp*`, or real tokens. Scrub `runs/` for secrets before committing logs.

## 6. First-Step Protocol When Building

1. Read `plan.md`, this file, `tasks/README.md`, and the task file completely. In an autopilot session run the Bootstrap in `tasks/AUTOPILOT.md` first (it installs and configures Tirion and Omega itself, only from the official sources, after reading any installer). Then check `node -v`, `tirion --version`, `omega --version`, `gh auth status`.
2. Follow `tasks/README.md`: lowest `todo` task whose dependencies are `done`. For the human part of any task: ask in an interactive session; in an unattended (autopilot) session log it to `tasks/BLOCKED.md` and continue with what is possible.
3. Verify every Omega and Tirion API against installed types/`--help` before use.
4. Run `npm run typecheck && npm test`, then the task's verification, before opening the PR.
5. Report honestly: failing checks, skipped steps, and deviations go in the PR body.
