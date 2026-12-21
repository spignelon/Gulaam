# 12 — SonarQube Cloud + CI, gate green

- **Status:** todo
- **Depends on:** 01 (do this early, right after T02)
- **Branch:** `task/12-sonarqube-cloud-and-ci`
- **Plan reference:** PLAN.md §1, §6 Phase 4; CLAUDE.md §1 rule 3, §4.5

## Goal
The default SonarQube Cloud Quality Gate is checked on every push to `main` and on every PR, and it passes.

## Human steps (ask the user, do not attempt)
- [ ] Make the repo **public** (required for the free SonarQube Cloud tier and for the hackathon)
- [ ] Import `Gulaam` into SonarQube Cloud, note the org and project key
- [ ] Create `SONAR_TOKEN` and add it as a GitHub Actions secret (`gh secret set SONAR_TOKEN`)
- [ ] Turn off Automatic Analysis in SonarQube Cloud (CI-based analysis is needed for coverage)

## Agent deliverables
- `.github/workflows/ci.yml`: Node 22, `npm ci`, `npm run typecheck`, `npm test` (writes lcov), then the SonarQube Cloud scan action with fetch-depth 0; runs on push to `main` and on PRs; pin actions to a version or SHA
- `sonar-project.properties` updated with the real org/project key and lcov path
- Do **not** touch the gate definition or exclusions to get green. Only legitimate exclusions (e.g. `tests/fixtures/**` from duplication) with a comment explaining why

## Acceptance criteria
- [ ] CI is green on a PR and on `main`
- [ ] Quality Gate status is `OK` in SonarQube Cloud on `main`
- [ ] Coverage is reported to Sonar (not 0%)
- [ ] Secrets scan: `git log -p | grep -i sonar_token` shows no token value
