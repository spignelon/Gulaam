# Build log

## 2026-12-22 — Bootstrap (Claude Code supervisor)

- Tirion installer downloaded to a file and audited (sources only `github.com/tirioncode/tirion`; SHA-256 + Developer ID verified; no sudo/eval). Installed `tirion 0.6.0.998+810b44006d6a` to `~/.local/bin` with `--no-app --no-shell-update`. `tirion doctor`: all ok.
- `npm i -g @future-agi/omega` → `omega 1.9.0`.
- `node v22.22.2`, `gh` logged in (scopes gist, read:org, repo, workflow; push access on spignelon/Gulaam), git 2.54.0, jq, caffeinate; tmux installed via Homebrew (3.8a).
- Tirion providers: openrouter not configured. OpenRouter key is free tier → blocked (see tasks/BLOCKED.md B1). Providers not configured; no keys written to disk.
- T00 Part B steps 1–4: fork created, remotes verified, tests pass (40.6 s), coverage checkpoint failed (tasks/BLOCKED.md B2). Steps 5–8 not started.
- Re-check after b20f2ed: free models allowed; live quota 50/50 remaining; kickoff model fields still missing; Sonar env still unset; target coverage blocker unchanged.

### Supervisor decisions (user delegated: "take decision on your own")

- **Target:** keep `PushpenderIndia/gulaam-target`. Line coverage alone gives 0 files < 80 %, so the gap criterion becomes **branch < 95 % or lines < 100 %** → 14 non-generated files (events, abortable-sleep, dispatcher, outputs, realtime, jobs, assets, models, client, modelRequests, modelRoutes, transport, credentials, exceptions). Mutation score stays the acceptance proof.
- **Model:** `nvidia/nemotron-3.5-super-vl:free` for both `dev` and `shift` Tirion profiles (OpenRouter, keys read from env vars only). Smoke test: exit 0, `success`, 2 provider requests, file written via tool. Rejected: `z-ai/glm-5.3:free` (upstream rate-limited, 0 tool calls in 3 min), `google/gemma-4-31b-it:free` (429 upstream), `nvidia/nemotron-3-ultra-550b-a55b:free` (404).
- **Quota:** one account, 50 free req/day, resets 00:00 UTC (05:30 IST). Dev uses the Dec 21/22 UTC days; the shift starts after 05:30 IST Dec 23 on a fresh day. Local fallback for dev: `ollama pull qwen3:8b`.
- **Not used:** Tirion's `claude_code` provider (it is signed in to an employer Team plan).

### T00 Part B steps 5–6

- `TARGET_EXCLUDE_GLOBS=src/low/generated/**,src/low/version.ts,**/*.test.ts` (openapi-ts output; version file written by scripts/gen-version.mjs).
- Target is a pnpm repo (`packageManager: pnpm@11.26.0`; its package-lock.json is stale). Stryker 10.2.0 + vitest-runner added with pnpm; `plugins` must be listed explicitly under pnpm. Pushed to fork `main` as 2d5fa28.
- `pnpm exec stryker run -m src/sdk/events.ts`: 71 mutants, 57 killed, 7 survived, 7 no coverage, score 80.28 %, **1 m 18 s** (< 2 min OK).
- Step 7 (Sonar baseline) blocked: `SONAR_TOKEN` / `SONAR_ORG` not in environment.

## T01 — Scaffold + CI + Sonar ([#1](https://github.com/spignelon/Gulaam/pull/1), merged e5ccf87)

- Tirion session `sess_9ea6897f429e3342`, model `nvidia/nemotron-3.5-super-vl:free`, 4 rounds, 20 provider requests (22 of the day's 50 used incl. smoke tests).
- r1: permission_fail (network for `git ls-remote`) → supervisor supplied action SHAs in the brief instead of widening permissions (a settings change to allow it was refused by the supervisor's own guard).
- r2: permission_fail (Tirion floor refuses `.env*` writes) → supervisor wrote `.env.example` verbatim from plan.md §9 (disclosed in PR).
- r3: files written; permission_fail on `npm install` (network) → run by supervisor.
- Review: `TS5097` `.ts` import extension in tests/version.test.ts → r4 Tirion fixed (`.js` NodeNext import). Supervisor re-ran `npm ci && typecheck && build && test`: pass, 100 % coverage.
- CI: all steps green; SonarCloud Code Analysis check `success` on PR and on `main`. Sonar raised no issues (nothing to fix). The SonarCloud project is not readable through the public API (private), so the gate is read from the GitHub check.

## T02 — Types, config, logger, manifest (in progress, branch `task/02-core-types-config-logger`, 5104ff3)

- Tirion session `sess_82982811291e85f5`, `nvidia/nemotron-3.5-super-vl:free`.
- r1: 18 requests, success. Supervisor check: typecheck pass, 20/20 tests, coverage 88 %.
- Review sent back: (1) `affordableItems` returned MAX_SAFE_INTEGER on NaN → unlimited spend on a failed quota read; (2) duplicate TARGET_REPO_PATH error; (3) cognitive complexity > 12 in `buildConfigFromEnv` / `validateNumberRanges`; (4) `catch { return {} }` swallowed a corrupt manifest and `recordRestart` wrote `start: ''`; (5) manifest branch coverage 46 %.
- r2 attempt on local `qwen3:8b` (Ollama): smoke test worked (3 requests, ~40 s/request), but the round and the Ollama server were killed by Claude Code for critical memory pressure on this 16 GiB machine. No files changed. **Local fallback abandoned.**
- r2 on OpenRouter, 9 requests (all that was left): `incomplete / step_limit`. Fixes 1–4 applied (table-driven parsing, safe `affordableItems`, single error, manifest throws on corrupt/missing). Fix 5 (manifest tests) not done: manifest branch coverage 42.85 %. typecheck pass, 22/22 tests, overall 96.5 % lines.
- Daily free quota exhausted: `{used: 50, limit: 50, remaining: 0}` at 02:20 IST. Next reset 05:30 IST.
- **Model switch (user-approved, 2026-12-22 ~11:00 IST):** development rounds now run Tirion on `claude-sonnet-5-5` via Tirion's `claude_code` provider (the user's Claude Team plan; no key stored). The real shift stays on OpenRouter free.
- r3 (`claude-sonnet-5-5`, 26 s, ~$0.31 notional): manifest tests added. Supervisor check: typecheck pass, 28/28 tests, lines 98.1 %, manifest.ts 100 % lines / 70 % branches, config.ts 98.1 % lines.

## T03 — State layer

- Tirion session `sess_8274a3b683ce1c81`, `claude-sonnet-5-5` (Team plan via `claude_code`).
- r1: 13 requests, 3 m 11 s, success. Used omega-memory `FileMemoryStore` (read from installed `.d.ts`; `encryption: false`, `readLog: false`). Journal tail repair via a recovery marker line (never rewrites the file). Supervisor check: typecheck + build pass, 69/69 tests, src/state 97.2 % lines.
- Review sent back: state-layer warnings were logged as `[QUEUED]`, which would make the night-shift log misleading → r2 (17 requests) added a `STATE` log stage. Re-verified: typecheck pass, 69/69 tests.

## T04 — Sonar & GitHub clients

- Tirion session `sess_52e65820f85fff6c`, `claude-sonnet-5-5`.
- Supervisor pre-verified facts given in the brief (Tirion has no network): `@sonar/scan` 5.1.0 `--help` (only `-D/--define`, `-v`, `-X`, `-h`), SonarQube Cloud endpoints, gh flags, Scout gap criterion.
- r1: 13 requests, 6 m 34 s; 30 files; 183/183 tests, src/integrations 99.1 % lines. Tirion disclosed one python3 shell edit of sonarClient.ts (content re-verified).
- Review sent back: (1) `commit` was not journalled (CLAUDE.md §4.3); (2) clean-tree recovery ran `reset --hard`/`clean -fd` with no check of which repo it touched → r2 (19 requests) added journalled commits and `RecoveryRefusedError` guards (toplevel = target path, origin = fork, not Gulaam's own checkout). 194/194 tests, typecheck pass.
- Sonar on PR #4: Quality Gate passed but **2 new issues** (S5852-style regex backtracking in `slugify`, gitOps.ts:49 and :51) → r3 (3 requests) replaced the anchored-quantifier trims with an index scan, added a 10k-dash test. 197/197 tests. Fixed in a follow-up commit on the same PR.

## T05 — Tirion worker

- Tirion session `sess_dc04f8b213e00ad2`, `claude-sonnet-5-5`. Supervisor supplied the verified `tirion --help` flags, observed exit codes and real result-file samples; noted that `usage.turn.provider_request_attempts` is per call while `usage.session` is cumulative across resumes.
- r1: 7 requests, 3 m 11 s, success. 249/249 tests; tirionWorker 99.4 %, quotaReader 100 %, prompts 100 % lines. Tirion disclosed a shell heredoc append to errors.ts (pure append, reviewed).
- Supervisor real smoke test (scratch script, not repo code): `runTirion` against the real tirion 0.6.0.998 binary with profile `claude` → `success`, 2 requests, 5.0 s, session `sess_78fa97db4dd8cbfe`, file written. All flags match CLAUDE.md §4.2; no change needed.
- Sonar on PR #5: 1 new issue (regex backtracking, quotaReader.ts:73 trailing-slash strip) → r2 (3 requests) linear `stripTrailingSlashes` + long-input test. 250/250 tests. Fixed on the same PR.

## T06 — Mutation runner

- Tirion session `sess_8be3377fa4b73e38`, `claude-sonnet-5-5`; supervisor supplied real Stryker report schema, timings and counts from the fork.
- r1: 16 requests. Code complete; Tirion ended `incomplete` only because vitest also collected the Omega cookbook `*.test.mjs` files the supervisor had saved under `.build/omega-ref/` for T07 (they import `@omega/core`). **Supervisor mistake, not Tirion's**: renamed those reference files to `*.test.mjs.txt`; no repo change. 325/325 tests.
- Supervisor real run (scratch script) on the fork's `src/sdk/events.ts`: tests green, 71 mutants, killed 57, survived 7, no coverage 7 → kill-rate 57/64 = **89.06 %**, pass at 70, 79.5 s. Survivor text for the retry prompt verified (lines 78, 90, 99, 101, 109 `typeof … === "string"` → `true`). Fork tree left clean.
- Sonar on PR #6: **Quality Gate FAILED** (Reliability C on new code): `.map(describeSurvivor)` passes the array index implicitly (mutationParser.ts:213) → r2 (11 requests) explicit arrow wrapper + format-pinning test; Tirion checked src/ for the same pattern. 326/326 tests. Fixed on the same PR.

## T07 — Omega shift workflow

- Tirion session `sess_209eb81c7f69575d`, `claude-sonnet-5-5`. Supervisor downloaded Omega cookbook 39/41/46/52 and the supervise-cli how-to into `.build/omega-ref/` (git-ignored) and verified all 16 needed exports exist in `@future-agi/omega-core` 1.9.0; the brief flagged that the recipes import the forbidden `@omega/core` scope and must be translated.
- r1: 58 requests, 19 m 18 s, 55 files. Four roles as declared Omega `agent`s with no tools (Scout, TestForge, MutationJudge, Gatekeeper) owning `toolStep`s in one `defineWorkflow` graph; the only LLM call is Gatekeeper's `agentStep('body')` (PR body, template fallback). Checkpointer: `FileWorkflowRunStore` under `runs/omega/`, durability sync.
- Supervisor check: typecheck + build pass, 375/375 tests, src/workflow 97.0 % lines; no `@omega/` import; merge guarded twice (Gatekeeper → REFUSED, and `githubClient.markReadyAndMerge` throws `MergeRefusedError` unless OK + 0 new issues).
- Deviations accepted: (1) failed tool steps are resumed by stamping Omega's public `WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY` (a real SIGKILL already leaves it; T10 will prove the real case); (2) recipe 52's `CommandSubagentRunner` not used (stdin task, no result file / exit policy) — TestForge supervises Tirion via tirionWorker and journals each round as `<item>:tirion:r<n>`; (3) Omega's run store needs a writable `OMEGA_HOME` (default `~/.omega`); (4) extra outcomes `DEFERRED` (exit 75 exhausted) and `LOCAL_ONLY` (demo mode).

## T09 — Morning report (built in parallel with T08 in a separate worktree)

- Tirion session `sess_0b6d85d0d363918a`, `claude-sonnet-5-5`.
- r1: 32 requests, 7 m 31 s. 403/403 tests, src/report 98.3 % lines. Supervisor rendered the sample report and screenshotted it in headless Chrome at 1280 px and in a 375 px frame (the first 390 px screenshot looked cut off only because headless Chrome has a minimum window width); layout and escaping verified.
- Sonar on PR #8: **Quality Gate FAILED** (Reliability D on new code): `.sort()` without a compare function (src/report/load.ts:158) → r2 (4 requests) `localeCompare` + ordering test. 404/404 tests; gate green, 0 new issues, 97.0 % new coverage. Merged.

## T08 — CLI, shift loop, preflight, demo (PR #9)

- Tirion session `sess_7d397917122276bd`, `claude-sonnet-5-5`.
- r1: ended `permission_fail` after writing the CLI, loop, preflight, quota and demo fixture (559 tests); committed as the base for review.
- r2 (16 requests): wire the real T09 report, `npm ci` for a missing fixture install, thin `src/index.ts`.
- First real `npm run demo`: the pipeline ran end to end but every Tirion call ended `permission_fail` — the copy's `node_modules` was a symlink to the fixture, so Vite wrote `.vite-temp` outside Tirion's workspace.
- r3 (cancelled once part-way by a user stop, then resumed; 6 + 2 requests): install dependencies inside the throwaway copy; `budget=N/unlimited` display.
- Second real demo: 5 files, all Tirion rounds `success` (20 requests), Stryker kill-rates 100 / 97.33 / 95.83 / 94.29 / 90.57 % (258 of 269 mutants killed), 5 min, all `LOCAL_ONLY`.
- r4 (10 requests): the report counted `LOCAL_ONLY` as "unfinished" → its own "kept local" outcome and opener. 628/628 tests.
- Supervisor hand-fix (disclosed in the PR): `fixtures/demo-target/package-lock.json` generated with `npm install` (Tirion has no network).
- Sonar on PR #9: gate passed first time, 0 new issues, 98.0 % new coverage. Merged.

## Fix — Stryker timeout no longer spends the Tirion retry (PR #10)

- Found by a real local-mode run on a clone of the fork (`src/sdk/models.ts`, 1,003 mutants): Stryker hit its 15-minute limit, MutationJudge treated that as weak tests and spent the one Tirion retry with 0 surviving mutants (24 wasted requests).
- Tirion session `sess_96cf73351d183a22`. r1 was recorded live for the demo video; it ended `incomplete` because two spawn-based entrypoint tests timed out under a loaded parallel suite (they flaked on the baseline too, which Tirion proved by stashing its changes). r2 (5 requests): explicit 30 s timeouts for those spawn tests, and `DEFERRED` now logs its real reason; only provider-connection deferrals stop the cycle.
- Supervisor: added `STRYKER_TIMEOUT_MINUTES=30` to `.env.example` (disclosed). Full suite twice: 637/637. Sonar: 0 new issues, 100 % new coverage. Merged.

## Fix — durable Omega tool journal (PR #11)

- Found by the same real run: after `kill -9` + restart, Omega warned `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT: tool calls re-run on resume`. Our effects journal still kept every side effect to one, but Omega's own journal was not configured.
- Tirion session `sess_ac3e1f13d5ac7e7a`. r1 stopped on a permission request while exploring; r2 (9 requests), restricted to in-repo file tools and npm checks: `FileOmegaDurableTaskJournalStore` at `runs/omega/tool-journal.json` (per-item run id), every tool step annotated idempotent (`gatekeeper_brief` read-only), tests for crashes at `mutation`, `gate` and `tirion-after` with no journal-absent warning. 644/644. Sonar: 0 new issues, 100 % new coverage. Merged.
- Re-run on the fork clone after the merge (local mode, `kill -9` during Stryker): resumed from the Omega checkpoint at `verify`, no journal warning, effects journal shows each key once, kill-rate 82.43 % (821 of 1,003). Recorded for the demo video.

## Correction — whose Claude plan (2026-12-22 ~16:45 IST)

The lines above that say Tirion's `claude_code` provider is "signed in to an employer Team plan" (Bootstrap) and "the user's Claude Team plan" (model switch) were written by the supervisor (Claude Code) from its own assumption. On 2026-12-22 the user confirmed the plan is their **personal** plan, not an employer's. The original lines are left unchanged, as every log here is append-only. The overnight shift runs on a paid model key that the user personally owns.
