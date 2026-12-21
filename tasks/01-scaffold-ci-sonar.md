# 01 — Scaffold + CI + SonarQube gate

- **Status:** todo
- **Depends on:** —
- **Branch:** `task/01-scaffold-ci-sonar`
- **Plan reference:** plan.md §1, §6; CLAUDE.md §2, §3, §4.5

## Goal
A valid Node/TS ESM project with CI and SonarQube Cloud analysis, green from its **first** commit, so the gate is never red on `main`.

## Human steps (must be done before an unattended session; ask the user if interactive, otherwise `BLOCKED.md`; do not attempt)
- [ ] Make `Gulaam` **public** (free SonarQube Cloud and hackathon requirement)
- [ ] Import it into SonarQube Cloud (org + project key), turn off Automatic Analysis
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
