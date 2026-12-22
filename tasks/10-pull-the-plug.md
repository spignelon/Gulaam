# 10 — Pull-the-plug verification

- **Status:** in-progress
- **Depends on:** 08, 00
- **Branch:** `task/10-pull-the-plug`
- **Plan reference:** plan.md §1, §7; AGENTS.md §1 rule 4, §4.3

## Goal
Reproducible proof that `kill -9` mid-item loses no finished work and duplicates nothing. **This is the gate for starting the shift (Dec 22 ~20:00 IST for a daytime build; Dec 23 ~08:00 IST for an overnight build): if it fails, cut features, not the test.**

## Deliverables
- `scripts/pull-the-plug.sh` (shellcheck-clean, `set -euo pipefail`): starts a multi-item run, waits until item 1 is complete and item 2 is mid-pipeline, `kill -9`, restarts, and asserts:
  - item 1 logs `skipped (checkpoint)`
  - item 2 resumes from its next stage with no repeated Tirion call and no repeated commit
  - `runs/effects.jsonl` has no duplicate keys; the target has no duplicate branch, PR or merge
  - Exits non-zero on any violated assertion
- Works in both modes: `--demo` (`RUN_MODE=local`) and the real target
- Output saved to `runs/pull-the-plug/` (separate from the real shift's log)

## Acceptance criteria
- [ ] Passes twice with the kill landing at different stages
- [ ] Passes on `--demo` and on the real target
- [ ] The PR includes the log excerpts that prove each assertion
- [ ] **Before the real shift (T12):** test artifacts (`runs/omega`, `runs/items`, `effects.jsonl`, test logs) are cleared and the target is clean

## Human step
The user records the screen capture of this for the demo video (60 s of the 3 min).
