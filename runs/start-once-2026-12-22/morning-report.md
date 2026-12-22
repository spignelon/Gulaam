# Gulaam morning report

_While you slept, Gulaam looked at 1 file: 1 merged, 0 refused, 0 quarantined. A quiet night: every file that reached the gate walked through it._

## Shift summary

- Started: 2026-12-22 19:35:42+05:30
- Ended: 2026-12-22 19:57:00+05:30
- Duration: 21m 18s
- Cycles: 1
- Files: 1 (merged 1, refused 0, quarantined 0, kept local 0, deferred 0, unfinished 0)
- Pull requests opened: 1
- Mutation kill-rate: 82.69% mean over 1 scored file
- Coverage delta: SonarQube Cloud: first reading against last reading, 2 readings in all.
  - First reading: 2026-12-22 19:35:42+05:30 (start)
  - Last reading: 2026-12-22 19:57:00+05:30 (after merge, item src-sdk-models)
  - Overall coverage: 94.1% to 94.8% (+0.7 points)
  - Line coverage: 95.3% to 95.8% (+0.5 points)
  - Branch coverage: 92.7% to 93.6% (+0.9 points)

## Highlights

- **Closest call:** src/sdk/models.ts scraped by with a 82.69% mutation kill-rate (the only scored file) and ended merged.
- **Most stubborn file:** None. Every file went through on the first Tirion round.

### The night, in order

- 2026-12-22 19:35:42+05:30 (start): The shift clocks in.
- 2026-12-22 19:35:42+05:30 (pick): Scout picks the next victim (src-sdk-models): selected src/sdk/models.ts: score 13568, 0 files skipped as quarantined or finished
- 2026-12-22 19:55:51+05:30 (merged): src-sdk-models: merged PR #1 into main of PushpenderIndia/gulaam-target
- 2026-12-22 19:57:00+05:30 (end): The shift clocks out.

## Pull requests opened

| PR | Title | Outcome | Kill-rate | Sonar verdict |
| --- | --- | --- | --- | --- |
| [#1](https://github.com/PushpenderIndia/gulaam-target/pull/1) | Tests for src/sdk/models.ts | Merged | 82.69% | Sonar gate OK with 0 new issues |

## Refused to merge / Quarantined

### Refused to merge

Nothing was refused: no pull request failed the SonarQube Cloud gate or was left as a draft.

### Quarantined

Nothing was quarantined: every file that got tests had them trusted by the mutation check.

## Crash resilience

- Restarts: 0
- Steps skipped via checkpoint: 0
- Resumed from a checkpoint after an interruption: 0
- Duplicate effects: 0 (of 5 journal entries)
- Truncated-line recovery markers in the effects journal: 0

## Tirion and model efficiency

- Invocations: 1 (retries: 0, not successful: 0)
- Exit classifications: success 1
- Provider requests: 19
- Tokens: 1175729 in, 22536 out
- Approximate Tirion wall time (gaps between log lines): 3m 36s
  - src-sdk-models round 1: about 3m 36s

## Omega traces

- Spans: 5
- Total duration: 19m 45s
- Median duration: 1m 24s
  - chain tirion.invoke: 1 span, total 3m 36s, median 3m 36s
  - tool sonar.gate: 1 span, total 776 ms, median 776 ms
  - tool sonar.scan: 2 spans, total 2m 32s, median 1m 16s
  - tool stryker.run: 1 span, total 13m 36s, median 13m 36s

## Log integrity

- Log lines: 57
- SHA-256: 74a262587ed49f698fcfec122612d0d1cf783f16d891ee29c958f827b290b62f
- Final: matches the log on disk.
- Gulaam build: 2a3bab4be2f08dbff5c6965a00f36f750b718897, Node v22.22.2, pid 41613

## Data problems

No missing, unreadable or corrupt state files were found.

Generated 2026-12-22T14:27:00.843Z from saved state in runs/ alone: no model calls, nothing edited or backfilled.

