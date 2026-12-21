# Gulaam — Task Board

Each file in this folder is one self-contained unit of work derived from `PLAN.md` and `CLAUDE.md`.
**One task = one branch = one PR = one merge.** Tasks are done in order unless the dependency column allows parallel work.

## Workflow (for Claude Code / Tirion)

1. Pick the lowest-numbered task whose status is `todo` and whose dependencies are all `done`.
   If a task is marked **human**, stop and ask the user — do not attempt it.
2. Read `CLAUDE.md`, `PLAN.md`, and the task file completely. Do not start without them.
3. Branch from up-to-date `main`: `git switch main && git pull && git switch -c task/<NN>-<slug>`.
4. Set the task's `Status:` to `in-progress` in its file (first commit on the branch).
5. Implement only what the task's **Deliverables** list. Out-of-scope ideas go in the PR description, not the diff.
6. Run `npm run typecheck && npm test` (once T01 exists). Every **Acceptance criteria** box must be genuinely true.
7. Set `Status: done` and tick the boxes in the task file, add a one-line entry to the log table below.
8. Commit small and imperative (`feat(state): add atomic checkpoint store`), push, and open a PR with `gh pr create`.
   The PR body must contain: what changed, how it was verified (commands + results), and any deviation from the task.
9. Merge only when checks pass (typecheck, tests and — after T10 — the SonarQube Cloud Quality Gate). Squash-merge, delete the branch.
   If a check fails, fix it on the branch. Never weaken tests, Sonar rules, or the gate to get green.
10. Switch back to `main`, pull, and move to the next task.

Never commit `.env`, tokens, or `node_modules/`. Never install anything from the `@omega/*` npm scope (the correct packages are `@future-agi/omega-*`).
If Claude Code (not Tirion) writes a task's code, note it in the PR so `README.md` disclosure (T13) stays accurate.

## Index

| # | Task | Depends on | Who | Status |
|---|------|-----------|-----|--------|
| 00 | [Tooling & target repo setup](00-tooling-and-target-repo.md) | — | **human** | todo |
| 01 | [Project scaffold](01-project-scaffold.md) | — | agent | todo |
| 02 | [Types, config & shift logger](02-types-config-logger.md) | 01 | agent | todo |
| 03 | [Checkpoint store & effects journal](03-checkpoint-and-effects.md) | 02 | agent | todo |
| 04 | [Quarantine memory](04-quarantine-memory.md) | 02 | agent | todo |
| 05 | [SonarQube & GitHub clients](05-sonar-and-github-clients.md) | 02, 03 | agent | todo |
| 06 | [Tirion worker](06-tirion-worker.md) | 02 | agent | todo |
| 07 | [Mutation runner](07-mutation-runner.md) | 02 | agent | todo |
| 08 | [OpenRouter provider](08-openrouter-provider.md) | 02 | agent | todo |
| 09 | [Morning report generator](09-morning-report.md) | 02, 03 | agent | todo |
| 10 | [Omega shift workflow](10-shift-workflow.md) | 03–09 | agent | todo |
| 11 | [CLI entry & durable overnight loop](11-cli-and-durable-loop.md) | 10 | agent | todo |
| 12 | [SonarQube Cloud + CI, gate green](12-sonarqube-cloud-and-ci.md) | 01 (ideally early) | agent + **human** | todo |
| 13 | [Pull-the-plug verification](13-pull-the-plug-verification.md) | 11, 00 | agent + **human** | todo |
| 14 | [README & tool disclosure](14-readme-and-disclosure.md) | 11 | agent | todo |
| 15 | [Real 6.5h unattended shift](15-unattended-shift.md) | 13, 00 | **human** | todo |
| 16 | [Demo, social & submission](16-demo-and-submission.md) | 15, 14 | **human** | todo |

Task 12 only needs the scaffold, so do it right after T01/T02 — a green Sonar gate from the first commits is worth 25 points.

## Log (append one line per merged task)

| Task | PR | Merged | Notes |
|------|----|--------|-------|
