# 00 — Tooling, model & target repo

- **Status:** todo
- **Depends on:** —
- **Who:** two parts. **Part A is the user's credentials and accounts** (`AUTOPILOT.md` → "What you must provide"); installs and configuration are done by autopilot's Bootstrap. **Part B is Claude Code's** (fork and verify the target). Claude Code must not attempt Part A and must stop at Part B's checkpoints if a precondition fails. Where a step says "stop and ask", an unattended session writes `tasks/BLOCKED.md` instead.
- **Plan reference:** plan.md §3, §4

## Goal
The machine, the model quota and the target codebase are ready so nothing blocks the 6.5 h shift later.

## Part A — human credentials; tools are bootstrapped by autopilot
With `INSTALL_TOOLS: yes`, autopilot installs and configures Tirion and Omega itself (see `AUTOPILOT.md` → Bootstrap). The user only supplies credentials and accounts. The checklist below is what must be true when Part A is done, whoever did it.
- [ ] `node -v` >= 22.18
- [ ] Tirion installed (`curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`), `tirion --version` works
- [ ] **A model with a usable quota** (plan.md §4). Free models are allowed. Know your cap by reading it live (`GET https://openrouter.ai/api/v1/key`); OpenRouter documents 50/day (1,000 at ~9+ credits purchased) today, but the harness uses whatever the key reports. If development will use OpenRouter-free, expect it to stall on quota; use another provider's own free tier or a local model for development
- [ ] Tirion configured for it (`tirion auth login --setup`; https://www.tirioncode.com/docs/providers/); record the provider profile and base model names for `.env`
- [ ] Headless smoke test passes: `tirion --cd <dir> --prompt "say hi" --format result-json --prompt-permission-mode fail-on-ask`
- [ ] `npm i -g @future-agi/omega`, `omega setup`; star `future-agi/omega` on GitHub
- [ ] `gh auth status` OK with `repo` scope
- [ ] SonarQube Cloud account connected to GitHub, and a `SONAR_TOKEN` available

## Part B — Claude Code (target repo setup)
Target: fork of **`Comfy-Org/comfy-typescript-sdk`** (MIT). Work in a directory next to this repo, **not inside it**. Do each step and report the actual output; do not assume.

1. **Forking creates a public repo on the user's account, so it needs the user's go-ahead**: ask in an interactive session, or require `FORK_TARGET: yes` in the autopilot kickoff (otherwise log to `tasks/BLOCKED.md` and stop this task). Then:
   `gh repo fork Comfy-Org/comfy-typescript-sdk --clone --fork-name gulaam-target`
   Clone next to this repo as `../gulaam-target`. Record `TARGET_GITHUB_REPO=<user>/gulaam-target` and the absolute clone path as `TARGET_REPO_PATH`.
2. Verify the remotes: `origin` must be the user's fork, `upstream` the Comfy-Org repo. **Never push to or open PRs on `upstream`.** Optionally `gh repo set-default <user>/gulaam-target`.
3. `npm ci && npx vitest run` — it must pass; record the duration (target < 5 s). If the target needs network, secrets or services to pass, stop (ask if interactive; otherwise log to `tasks/BLOCKED.md`).
4. `npx vitest run --coverage` — list files under ~80% line coverage. **Checkpoint:** if fewer than 6 non-generated files qualify, stop (tell the user, or log to `tasks/BLOCKED.md` if unattended); do not silently pick another repo.
5. Find generated or vendored files (the repo has an `openapi-ts` generate script and a spec-drift check). Produce a glob list for `TARGET_EXCLUDE_GLOBS`.
6. Install `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` in the **fork**, add a minimal `stryker.config.json`, commit it on the fork's `main` and push to `origin` (our fork) only, and confirm `npx stryker run -m "src/<one-low-coverage-file>.ts"` completes; record the duration. If one file takes more than ~2 minutes, report that (user, or `tasks/HANDOVER.md` if unattended); it changes the cycle plan.
7. SonarQube Cloud: using the org and target project key from the kickoff (`SONAR_ORG`, `SONAR_TARGET_PROJECT_KEY`) and `SONAR_TOKEN` from the environment, run a baseline scan of the fork's `main` **locally** with `npx @sonar/scan` and the vitest lcov (no GitHub Actions or secrets on the fork). If the project must be created in the SonarQube Cloud UI first and doesn't exist, log it to `tasks/BLOCKED.md`. Confirm coverage and issues are visible via the API.
8. Leave the working tree clean and report: fork URL, clone path, test duration, coverage gaps (top 10 files), exclude globs, Stryker duration, Sonar project key.

## Acceptance
- [ ] Part A boxes confirmed by the user, with the Tirion provider profile and base model stated
- [ ] Part B steps 1–8 completed with real output recorded in `docs/BUILD_LOG.md` and reported to the user (or `tasks/HANDOVER.md` if unattended)
- [ ] No write, push or PR has been made to anything under `Comfy-Org/`

## Rules
The target is public open source we are allowed to fork. No employer code. Keep the upstream license; the README credits the upstream project.
