# 05 — SonarQube & GitHub clients

- **Status:** todo
- **Depends on:** 02, 03
- **Branch:** `task/05-sonar-and-github-clients`
- **Plan reference:** PLAN.md §4 (Scout, Gatekeeper), §6 Phase 2; CLAUDE.md §4.3, §4.5

## Goal
Deterministic (zero-LLM) access to the Sonar work queue, the Quality Gate, and git/PR operations.

## Deliverables
- `src/integrations/sonarClient.ts`: `/api/measures/component_tree` (uncovered files ranked by uncovered lines/complexity), `/api/issues/search`, `/api/qualitygates/project_status` (for branch and pull request), polling with timeout; defensive validation of every response; bearer token never logged
- `src/integrations/githubClient.ts`: list open PRs, fetch PR diff, ensure clean working tree (reset leftovers from a crash) before each item, create/checkout branch `gulaam/harden-<slug>`, commit, push, create draft PR, post PR comment/review. Every push/PR/comment goes through the effects journal from T03. All subprocesses use `spawn`/`execFile` with argument arrays; env has `GIT_TERMINAL_PROMPT=0`
- `DRY_RUN=true` makes every external write a logged no-op
- Tests with mocked `fetch` and a temp git repo (real git, no network)

## Acceptance criteria
- [ ] No `exec` with string interpolation anywhere (grep proves it)
- [ ] A second call to push/PR-create/comment with the same key performs no action
- [ ] Malformed or error API responses produce typed errors, not crashes or empty `catch {}`
- [ ] Dirty-tree recovery is tested against a real temporary git repo
- [ ] Coverage >= 80% on parsing/idempotency paths; `npm run typecheck && npm test` pass
