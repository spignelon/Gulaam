# 12 — Real 6.5 h unattended shift (human)

- **Status:** todo
- **Depends on:** 10, 09
- **Who:** the user, **or** Claude Code when the autopilot kickoff has `START_SHIFT: yes` (then Claude may only start it and afterwards observe read-only; see `AUTOPILOT.md`).
- **Run from a dedicated checkout.** Clone Gulaam to a separate directory (for example `../gulaam-shift`) at a pinned commit on `main`, `npm ci`, and run the shift **there**. Never `git pull`, switch branches or edit anything in that directory during the run. This is what lets README/docs work (T11) and other merges continue in the main checkout while the shift stays untouched. The manifest records the pinned SHA. Afterwards copy/commit `runs/` from the shift checkout into the main repo via a PR.
- **Quota-reset tip:** if the provider's daily counter resets mid-shift (OpenRouter: `QUOTA_RESET_AT_UTC`, currently 05:30 IST), a shift that straddles it gets two daily budgets. When the live quota is small, consider a start 1–3 hours before the reset, as long as the shift still finishes with time to spare. When quota is large, this doesn't matter
- **Quota during the shift:** README/doc work and any Tirion use during the 6.5 h must use the **dev** profile (the one used to develop Gulaam), never the shift's, so it cannot eat the shift's budget.
- **Clock:** start as soon as T09 and T10 are green (ideal: Dec 22 evening/night). **Absolute latest start: Dec 23, 10:00 IST.** If the first run dies, a second full run must also start by then. A late run cannot be recovered.
- **Plan reference:** plan.md §4, §7

## Goal
One genuine, uninterrupted 6+ hour run with a timestamped log, real PRs, and a Morning Report.

## Checklist
- [ ] Create the shift's `.env` in the dedicated checkout (mode 600, gitignored, secrets from the environment; never printed or committed). Clear test artifacts (`runs/omega`, `runs/items`, `runs/effects.jsonl`, `runs/pull-the-plug`, old logs); target clean; `RUN_MODE=real`
- [ ] `npm run preflight` passes (`affordableItems` at least `MIN_ITEMS_TO_START`; read any warning below `WARN_MIN_ITEMS`, and note in the README and report which model and quota tier this run used)
- [ ] Start in tmux with sleep inhibited, from the dedicated checkout: `tmux new -d -s gulaam 'cd ../gulaam-shift && systemd-inhibit --what=sleep npm run start'`
- [ ] Power and network stable (plugged in, no suspend, no VPN flaps)
- [ ] **Do not touch it** for the whole run. Answering anything counts as touching
- [ ] Afterwards: check log span >= 6 h, `runs/shift-manifest.json` (end time, log hash), the PRs and the report
- [ ] Scrub secrets from `runs/`, then commit `night-shift.log`, `shift-manifest.json`, `morning-report.{md,html}`; confirm the Sonar gate is still green on `main`

## Do not
Edit, trim or "clean up" the log. Faked logs disqualify. A failure that the log shows honestly is fine and often a good demo.
