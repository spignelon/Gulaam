# 14 — README & tool disclosure

- **Status:** todo
- **Depends on:** 11
- **Branch:** `task/14-readme-and-disclosure`
- **Plan reference:** PLAN.md §1, §2; hackathon submission requirement 1

## Goal
A README a judge can follow in five minutes.

## Deliverables
- `README.md`: what Gulaam does, why mutation testing, the 4-agent diagram, how Tirion + Omega + SonarQube Cloud fit together, setup (`.env`, target repo, `npm run start`), how to run the pull-the-plug test, where the 6-hour log lives (`runs/`), SonarQube Cloud project link and badge
- Note on the name: "Gulaam" as the author describes it (see PLAN.md header); do not rename
- **Tool disclosure:** Tirion is the primary builder; list any other AI tool used (including Claude Code for any task) and where, taken from the task PR notes
- Honest limitations section (free-tier rate limits, files that get quarantined and why)
- Do not claim anything that has not been run; every command in the README must have been executed

## Acceptance criteria
- [ ] A fresh clone following only the README reaches a green `npm test`
- [ ] No secrets or personal paths in the README
- [ ] Links resolve
