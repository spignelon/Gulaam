# 01 — Project scaffold

- **Status:** todo
- **Depends on:** —
- **Branch:** `task/01-project-scaffold`
- **Plan reference:** PLAN.md §5, §7; CLAUDE.md §2, §3, §6 step 2

## Goal
An empty-but-valid Node/TypeScript ESM project that typechecks, builds, and runs a trivial test, with every config file the plan lists.

## Deliverables
- `package.json`: `"type": "module"`, `engines.node >= 22.18`, scripts from CLAUDE.md §3 (`build`, `typecheck`, `test`, `start`, `start:once`, `report`). Replace the existing `npm init` stub.
- Dependencies: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`; dev: `typescript`, `vitest`, `@vitest/coverage-v8`, `@types/node`, `tsx`. **Nothing from `@omega/*`.**
- `tsconfig.json` (strict), `vitest.config.ts` (coverage via v8, lcov output for Sonar)
- `sonar-project.properties` (sources `src`, tests `tests`, lcov path)
- `.env.example` exactly as PLAN.md §7 (placeholders only; strip the markdown-link artifacts such as `[https://…](https://…)` from URLs)
- `.gitignore` (`.env`, `node_modules`, `dist`, `coverage`, `*.tmp`, `*.tmp.*`)
- `LICENSE` (MIT)
- `src/index.ts` placeholder and one trivial passing test in `tests/`
- `runs/.gitkeep`

## Acceptance criteria
- [ ] `npm ci` works from the committed lockfile
- [ ] `npm run typecheck`, `npm run build`, `npm test` all pass
- [ ] `grep -r "@omega/" package.json package-lock.json` finds nothing
- [ ] `.env.example` contains no real secrets and no malformed URLs
- [ ] `.env` is gitignored

## Out of scope
Any real feature code.
