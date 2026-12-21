# 09 — Morning report generator

- **Status:** todo
- **Depends on:** 02, 03
- **Branch:** `task/09-morning-report`
- **Plan reference:** PLAN.md §1 (Morning Report bonus), §6 Phase 3; CLAUDE.md §4.6

## Goal
Regenerate an honest report from checkpoints alone, so it works after a crash and with zero LLM calls.

## Deliverables
- `src/report/morningReport.ts`: reads `runs/checkpoints/`, `runs/effects.jsonl`, quarantine memory and the log; writes `runs/morning-report.md` and `runs/morning-report.html`
- HTML is a **single self-contained file**: inline CSS, no CDN, no external fonts, dark mode, readable on a phone. HTML-escape all dynamic text
- Sections: shift summary (duration, cycles, coverage delta, mutation kill-rate), PRs reviewed/hardened and draft PRs opened (clickable URLs + Sonar status badge), **Refused to Merge / Quarantined** (every rollback, surviving mutant, gate failure — stated plainly), Crash Resilience (restarts, steps skipped via checkpoint, duplicate effects = 0), Tirion & OpenRouter efficiency
- Optional narrative paragraph slot: filled by an LLM `agentStep` later (T10); the generator must have a deterministic template fallback
- `npm run report` works standalone
- `tests/morningReport.test.ts` with fixtures, including a run with quarantined items and a run with zero items

## Acceptance criteria
- [ ] Generated HTML contains no `http(s)://` resource loads (only links to PR/Sonar URLs)
- [ ] Injection test: a checkpoint with `<script>` in a reason renders escaped
- [ ] Quarantined section is present and non-empty when quarantines exist; says so explicitly when none
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass
- [ ] A sample report is rendered and visually checked (screenshot noted in the PR)
