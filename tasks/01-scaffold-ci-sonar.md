# 01 — Scaffold + CI + SonarQube gate

- **Status:** in-progress
- **Depends on:** —
- **Branch:** `task/01-scaffold-ci-sonar`
- **Plan reference:** plan.md §1, §6; CLAUDE.md §2, §3, §4.5

## Goal
A valid Node/TS ESM project with CI and SonarQube Cloud analysis, green from its **first** commit, so the gate is never red on `main`.

## Repo and Sonar setup (done by autopilot Bootstrap when authorized: `MAKE_REPO_PUBLIC`, `SET_SECRETS`; otherwise the user does it, or `BLOCKED.md`)
- [ ] Make `Gulaam` **public** (free SonarQube Cloud and hackathon requirement)
- [ ] Create the SonarQube Cloud project (via API as a manual project, or import it in the UI) and make sure Automatic Analysis is off, because CI runs the scan
- [ ] `gh secret set SONAR_TOKEN`

## Agent deliverables
- `package.json` (replace the `npm init` stub): ESM, `engines.node >= 22.18`, scripts per CLAUDE.md §3 (stub the not-yet-built ones to a clear "not implemented" exit 1, except typecheck/build/test)
- Deps: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`; dev: `typescript`, `vitest`, `@vitest/coverage-v8`, `@types/node`, `tsx`. **Nothing from `@omega/*`**
- `tsconfig.json` (strict), `vitest.config.ts` (v8 coverage, lcov), `sonar-project.properties` (real org/key, lcov path)
- `.env.example` from plan.md §9, `.gitignore` (also ignore `.build/`, where raw Tirion result files go), `docs/BUILD_LOG.md` (header only), `LICENSE` (MIT), `runs/.gitkeep`, one trivial real test
- `.github/workflows/ci.yml`: Node 22, `npm ci`, `npm run typecheck`, `npm test`, a step that fails if `@omega/` appears in `package*.json` or if a secret-looking string is committed, then the SonarQube Cloud scan (fetch-depth 0). Runs on push to `main` and on PRs; pin actions
- Do **not** edit the Quality Gate or add exclusions to get green. Only legitimate ones (e.g. `fixtures/**` from coverage) with a comment saying why

## Acceptance criteria
- [ ] `npm ci && npm run typecheck && npm run build && npm test` pass locally
- [ ] CI is green on the PR **and** on `main` after merge
- [ ] SonarQube Cloud shows gate `OK` on `main` with coverage reported (not 0%)
- [ ] `grep -r "@omega/" package.json package-lock.json` is empty; `.env` is ignored
- [ ] The PR history includes at least one real Sonar finding that was fixed in a follow-up commit if Sonar raised any (do not invent findings)

## Out of scope
Feature code.
