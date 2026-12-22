# 04 — Sonar & GitHub clients

- **Status:** in-progress
- **Depends on:** 02, 03
- **Branch:** `task/04-sonar-github-clients`
- **Plan reference:** plan.md §5 (Scout, Gatekeeper); CLAUDE.md §4.3, §4.4, §4.5

## Goal
Deterministic, zero-LLM access to the Sonar work queue and gate, and to git/PR operations, including a `local` mode for the demo.

## Deliverables
- `src/integrations/sonarClient.ts`: uncovered files ranked by uncovered lines × complexity (`/api/measures/component_tree`), **open issues per file** (`/api/issues/search`), Quality Gate for branch and pull request (`/api/qualitygates/project_status`) with polling + timeout, "new issues on changed files" count. Validate every response; bearer token never logged
- **Scan runner** in `sonarClient.ts`: run the official scanner (`npx @sonar/scan`, argument array, `SONAR_TOKEN` via env) in the target with the vitest lcov path and `sonar.pullrequest.key/branch/base`; wait for the analysis task (`/api/ce/task`) to succeed; time out cleanly. Verify the scanner's real CLI flags (`npx @sonar/scan --help`) and the PR-analysis parameters against SonarQube Cloud docs before use, and say what you verified in the PR
- `src/integrations/githubClient.ts`: clean-tree recovery, create/checkout `gulaam/harden-<slug>`, commit, push, create draft PR, comment, **mark ready and merge into the fork's `main`** (key `${itemId}:merge:${pr}`; refuses unless called with a passing gate result and always passes `--repo "$TARGET_GITHUB_REPO"`), label `needs-human`. Every write goes through the effects journal and also checks the remote for an existing branch/PR. `spawn`/`execFile` with argument arrays only; env `GIT_TERMINAL_PROMPT=0`
- **Fork safety guard** (CLAUDE.md §4.3b): refuse to start if `TARGET_GITHUB_REPO` equals `TARGET_UPSTREAM`, isn't owned by the authenticated `gh` user, or the target's `origin` doesn't match. Every `gh` write passes `--repo "$TARGET_GITHUB_REPO" --base "$TARGET_BASE_BRANCH"` explicitly. Scout skips `TARGET_EXCLUDE_GLOBS`
- `RUN_MODE=local`: branches and commits only, no push/PR/Sonar calls on the target (used by `npm run demo`)
- Tests: mocked `fetch`; a real temporary git repo for branch/commit/dirty-tree recovery; duplicate push/PR create is a no-op

## Acceptance criteria
- [ ] A test proves the client refuses to run when the target repo is the upstream, and that no `gh` write omits `--repo`
- [ ] `grep -rn "exec(" src` finds no string-interpolated shell execution
- [ ] Malformed or error API payloads give typed errors, no crashes, no empty `catch {}`
- [ ] Sonar issues query and "zero new issues" gate check are covered by tests
- [ ] Coverage >= 80% on parsing and idempotency paths; typecheck/tests pass; Sonar gate green
