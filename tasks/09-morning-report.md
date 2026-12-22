# 09 — Morning report

- **Status:** in-progress
- **Depends on:** 02, 03
- **Branch:** `task/09-morning-report`
- **Plan reference:** plan.md §2 (bonus); CLAUDE.md §4.6

## Goal
A report that is clear, useful, a bit fun, and **honest about failures**, regenerated from saved state alone (works after a crash, zero LLM calls).

## Deliverables
- `src/report/morningReport.ts`: reads `runs/items/`, `runs/effects.jsonl`, quarantine memory, `runs/shift-manifest.json`, the log; writes `runs/morning-report.md` and a **single self-contained** `runs/morning-report.html` (inline CSS, no CDN/fonts, dark mode, phone-readable, every dynamic string HTML-escaped)
- Sections: shift summary (duration, cycles, coverage delta, mutation kill-rate); PRs opened with links and Sonar status; **Refused to Merge / Quarantined** (every revert, surviving mutant, gate failure in plain words, or an explicit "nothing refused" line); crash resilience (restarts, steps skipped via checkpoint, duplicate effects = 0); Tirion/model efficiency (invocations, retries, durations, usage); the log's SHA-256 so readers can verify it
- A one-line plain-language "what the night looked like" opener generated from counts by a template (no LLM). The page judges this bonus on "clear, useful, honest about what went wrong and fun to read": keep the tone human and lightly funny (night-shift jokes, named timeline of the night, a "closest call" and a "most stubborn file" callout), but never at the expense of honesty or plainness about failures
- Show merged vs refused vs quarantined clearly, with the Sonar verdict for each
- `npm run report` works standalone
- Tests with fixtures: normal run, run with quarantines, empty run, hostile input (`<script>` in a reason)

## Acceptance criteria
- [ ] HTML loads no external resources
- [ ] The hostile-input test renders escaped text
- [ ] Quarantine section is non-empty when quarantines exist and says so when none
- [ ] A sample report is rendered and visually inspected; mention that in the PR
- [ ] Coverage >= 80%; typecheck/tests pass; Sonar gate green
