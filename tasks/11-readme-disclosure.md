# 11 — README & tool disclosure

- **Status:** todo
- **Depends on:** 08, 10 (write it while the shift runs)
- **Branch:** `task/11-readme-disclosure`
- **Plan reference:** plan.md §1; hackathon submission item 1

## Goal
A README a judge can follow in five minutes.

## Deliverables
- What Gulaam does and why mutation testing; the four-role diagram; how Tirion, Omega and SonarQube Cloud connect (Sonar supplies queue and verdict, Omega orchestrates and persists, Tirion edits)
- Setup (`.env`, target, `npm run preflight`, `npm run start`), the **judge quick path** (`npm run demo` then `bash scripts/pull-the-plug.sh`), where the 6 h log and manifest live, SonarQube Cloud link and badge
- The name note: "Gulaam" as the author describes it
- **Tool disclosure:** state plainly that Tirion wrote the code and Claude Code supervised (briefed Tirion, reviewed diffs, ran checks, did git/PR/merge, set up the target fork). Derive any hand-fixes from the PR `Built-with:` lines (`gh pr list --state merged --json body`) and link `docs/BUILD_LOG.md`
- Target credit: the real shift runs against our fork of `Comfy-Org/comfy-typescript-sdk` (MIT). State that Gulaam only ever writes to the fork, never upstream
- Honest limitations: free-tier quotas, what gets quarantined and why, what is not built (open-PR review is stretch)
- Only commands that were actually run; no claims without evidence

## Acceptance criteria
- [ ] A fresh clone following only the README reaches green `npm test`, and `npm run demo` works
- [ ] No secrets or personal paths
- [ ] Links resolve
