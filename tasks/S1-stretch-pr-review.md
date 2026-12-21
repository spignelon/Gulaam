# S1 — Stretch: review and harden open PRs

- **Status:** todo (optional)
- **Depends on:** the real shift (T12) already running or finished. **Never** do this instead of the core path.
- **Plan reference:** plan.md §8

## Why it is cut
Reviewing existing PRs is crowded territory and adds failure modes (pushing to someone else's branch, conflicts) right where the pull-the-plug contract must stay simple.

## If there is time
- Scout lists open PRs whose Sonar "new code" coverage is below the gate
- TestForge pushes test-only commits to a `gulaam/pr-<n>-tests` branch (never the PR author's branch) and opens a PR into the PR's branch
- Gatekeeper posts one review comment: mutants killed, coverage delta, Sonar gate verdict, and what Gulaam refused to add
- All writes through the effects journal; same stages, same checkpointing

## Acceptance criteria
- [ ] Does not touch the core pipeline's passing tests
- [ ] A second run creates no duplicate branch, PR or comment
