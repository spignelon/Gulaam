# Provenance

[Back to the README](../README.md)

- **The plan was personal from the start.** Tirion's `claude_code` provider has always run on the author's personal Claude plan.
- **Old PR commits contain a wrong statement.** The build log in the commits of PRs #1–#12 calls that plan an "employer Team plan" or a "Team plan". That was a mistaken assumption by the supervisor (Claude Code) and was never true. No employer code, data, account or secret was used at any point.
- **What the 22 December rewrite did.** At about 16:37 IST on 2026-12-22, `main` was rewritten and force-pushed. The rewrite removed commit trailers (`Co-Authored-By` and `Supervised-by` lines naming Claude Code) and the supervisor's process notes (`CLAUDE.md`, `tasks/AUTOPILOT.md`, `tasks/HANDOVER.md`, `tasks/BLOCKED.md`, and the old `docs/BUILD_LOG.md`). The rewrite changed no source code, tests or configuration: the tree under `src/`, `tests/`, `fixtures/`, `.github/` and `package*.json` is identical before and after.
- **Effect on the PRs.** Because of the rewrite, the merge commits of PRs #1–#11 are no longer ancestors of `main`. The PRs themselves, their original commits, the SonarQube Cloud analyses and Tirion's follow-up fixes are unchanged on GitHub and remain the record of how Gulaam was built.
- **No further rewrites.** History will not be rewritten again; corrections are made in new commits.
