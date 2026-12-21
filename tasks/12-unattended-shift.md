# 12 — Real 6.5 h unattended shift (human)

- **Status:** todo
- **Depends on:** 10, 09
- **Who:** the user.
- **Clock:** start **≤ Dec 22, 22:00 IST**. **Absolute latest start: Dec 23, 12:00 IST.** If the first run dies, a second full run must also start by then. A late run cannot be recovered.
- **Plan reference:** plan.md §4, §7

## Goal
One genuine, uninterrupted 6+ hour run with a timestamped log, real PRs, and a Morning Report.

## Checklist
- [ ] Clear test artifacts (`runs/omega`, `runs/items`, `runs/effects.jsonl`, `runs/pull-the-plug`, old logs); target clean; `RUN_MODE=real`
- [ ] `npm run preflight` passes (it must show budget for >= 6 items)
- [ ] Start in tmux with sleep inhibited: `tmux new -s gulaam`, then `systemd-inhibit --what=sleep npm run start`
- [ ] Power and network stable (plugged in, no suspend, no VPN flaps)
- [ ] **Do not touch it** for the whole run. Answering anything counts as touching
- [ ] Afterwards: check log span >= 6 h, `runs/shift-manifest.json` (end time, log hash), the PRs and the report
- [ ] Scrub secrets from `runs/`, then commit `night-shift.log`, `shift-manifest.json`, `morning-report.{md,html}`; confirm the Sonar gate is still green on `main`

## Do not
Edit, trim or "clean up" the log. Faked logs disqualify. A failure that the log shows honestly is fine and often a good demo.
