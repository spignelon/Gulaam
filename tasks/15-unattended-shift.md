# 15 — Real 6.5h unattended shift (human)

- **Status:** todo
- **Depends on:** 13, 00
- **Who:** the user. Must start no later than the evening of **Dec 22 IST** so there is slack before the Dec 23 11:59 PM IST deadline.
- **Plan reference:** PLAN.md §6 Phase 5

## Goal
A genuine uninterrupted 6+ hour run with a timestamped log.

## Checklist
- [ ] Clear test checkpoints, `runs/effects.jsonl` and test logs; target repo clean; `DRY_RUN=false`
- [ ] Start in `tmux` with sleep inhibited: `systemd-inhibit --what=sleep npm run start -- --hours 6.5 --cycle-minutes 25`
- [ ] Do **not** touch it. Answering any prompt counts as touching it and breaks the rule
- [ ] Afterwards: inspect `runs/night-shift.log` (timestamps span >= 6h), the morning report, and the PRs on the target
- [ ] An agent may then scrub tokens from `runs/` and commit `night-shift.log`, `morning-report.md`, `morning-report.html` (CLAUDE.md §5)
- [ ] SonarQube Cloud gate still green on `main`

## Risks to check beforehand
- OpenRouter daily cap (50/day without credit) vs. planned item count
- Laptop sleep / power / network
