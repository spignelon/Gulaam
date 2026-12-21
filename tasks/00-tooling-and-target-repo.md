# 00 — Tooling & target repo setup (human)

- **Status:** todo
- **Depends on:** —
- **Who:** the user. Agents must not attempt this; they may only help verify it.
- **Plan reference:** PLAN.md §2, §6 Phase 0

## Goal
The machine and the target codebase are ready so agents can be developed and run against something real.

## Checklist
- [ ] `node -v` is `>= 22.18`
- [ ] Tirion installed and `tirion --version` works; authenticated with OpenRouter (`openrouter/free`)
- [ ] `npm i -g @future-agi/omega` done, `omega setup` run
- [ ] `gh auth status` is logged in
- [ ] `OPENROUTER_API_KEY` obtained (note the 50 requests/day cap unless the account has $10+ credit)
- [ ] Target repo forked as `gulaam-target` (small TypeScript + Vitest repo, 25–60 source files, tests < 3s), cloned locally
- [ ] Target repo connected to SonarQube Cloud, baseline scan on `main` done
- [ ] Stryker installed in the target; `npx stryker run -m "src/<file>.ts"` works on one file
- [ ] 2–3 realistic open PRs seeded in the target (new code with missing tests or edge-case bugs)
- [ ] Target repo has a working tree that is clean and `TARGET_REPO_PATH` is known

## Acceptance
User confirms each box. Record the target repo URL and local path in the PR/commit message of the task that follows (not in a committed file if it reveals anything private).

## Note
The target must be a repo you are allowed to use: your own, an open-source fork, or a sample app. No employer code.
