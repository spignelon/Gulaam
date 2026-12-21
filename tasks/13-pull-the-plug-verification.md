# 13 — Pull-the-plug verification

- **Status:** todo
- **Depends on:** 11, 00
- **Branch:** `task/13-pull-the-plug-verification`
- **Plan reference:** PLAN.md §6 Phase 4; CLAUDE.md §1 rule 4, §6 step 6

## Goal
Reproducible proof that `SIGKILL` mid-task loses no finished work and duplicates no PR.

## Deliverables
- `scripts/pull-the-plug.sh` (shellcheck-clean): starts a 3-item run, waits until item 1 is `SONAR_VERIFIED` and item 2 is mid-pipeline, `kill -9`s the process, restarts, and asserts:
  - item 1 logs `skipped (checkpoint)`
  - item 2 resumes at the next stage, with no repeated Tirion call or commit
  - `runs/effects.jsonl` has no duplicate keys; no duplicate PR on the target
- Output saved under `runs/pull-the-plug/` (separate from the 6-hour run log)
- A short section in the PR describing results with log excerpts

## Acceptance criteria
- [ ] Script exits non-zero on any violated assertion
- [ ] Run twice with the kill at different stages; both pass
- [ ] Test artifacts (checkpoints, effects) are cleaned before the real shift (T15)

## Human step
The user runs the final screen recording of this for the demo video.
