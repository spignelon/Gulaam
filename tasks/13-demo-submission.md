# 13 — Demo, social & submission (human)

- **Status:** todo
- **Depends on:** 12, 11
- **Who:** the user.
- **Clock:** submit by **Dec 23, 21:00 IST** (deadline 23:59 IST; the gap is slack, not feature time)

## Checklist
- [ ] Demo video **≤ 3:00**, must show both tools and the pull-the-plug test (the page names these); say plainly that nothing merges until SonarQube passes it, and show a real REFUSED item if the shift produced one (never stage one): what/why (15 s) → Tirion building + Sonar PR history with an issue found and fixed (35 s) → `npm run demo` with `kill -9` and resume (60 s) → real 6.5 h log, PRs, green gate (35 s) → Morning Report incl. quarantines (35 s)
- [ ] Star `future-agi/omega` before the deadline
- [ ] Post on X and LinkedIn (say it's for the Night Shift hackathon; tag Sonar, Future AGI, WeMakeDevs); posts live before submission closes
- [ ] On the WeMakeDevs project page: public repo, SonarQube Cloud project link (gate passing on `main`), run log in `runs/`, demo video, social links
- [ ] Feedback form on Tirion and Omega (what worked, what broke, what's missing)
- [ ] Re-read https://www.wemakedevs.org/hackathons/nightshift/rules against what was submitted

## Agent help available
Autopilot leaves drafts in `docs/submission-drafts.md` (post text, demo script with timestamps from the real log, feedback notes from `docs/BUILD_LOG.md`) and a `tasks/HANDOVER.md`. It never records, posts or submits. The user does.
