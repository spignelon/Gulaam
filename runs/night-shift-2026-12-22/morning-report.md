# Gulaam morning report

_While you slept, Gulaam looked at 13 files: 11 merged, 1 refused, 1 quarantined. Not every file behaved, and the sections below say exactly which ones and why._

## Shift summary

- Started: 2026-12-22 20:04:19+05:30
- Ended: 2026-12-23 02:34:19+05:30
- Duration: 6h 30m
- Cycles: 13
- Files: 13 (merged 11, refused 1, quarantined 1, kept local 0, deferred 0, unfinished 0)
- Pull requests opened: 12
- Mutation kill-rate: 89.09% mean over 12 scored files, range 78.46% to 98.59%
- Coverage delta: SonarQube Cloud: first reading against last reading, 11 readings in all.
  - First reading: 2026-12-22 20:04:20+05:30 (start)
  - Last reading: 2026-12-23 02:13:46+05:30 (after merge, item src-sdk-credentials)
  - Overall coverage: 94.8% to 97.5% (+2.7 points)
  - Line coverage: 95.8% to 97.4% (+1.6 points)
  - Branch coverage: 93.6% to 97.5% (+3.9 points)

## Highlights

- **Closest call:** src/sdk/realtime.ts scraped by with a 78.46% mutation kill-rate (the lowest of the night) and ended merged.
- **Most stubborn file:** src/sdk/events.ts needed 2 Tirion rounds and ended refused.

### The night, in order

- 2026-12-22 20:04:19+05:30 (start): The shift clocks in.
- 2026-12-22 20:04:20+05:30 (pick): Scout picks the next victim (src-sdk-realtime): selected src/sdk/realtime.ts: score 9964, 1 files skipped as quarantined or finished
- 2026-12-22 20:16:24+05:30 (merged): src-sdk-realtime: merged PR #2 into main of PushpenderIndia/gulaam-target
- 2026-12-22 20:34:20+05:30 (pick): Scout picks the next victim (src-sdk-modelrequests): selected src/sdk/modelRequests.ts: score 9390, 2 files skipped as quarantined or finished
- 2026-12-22 21:04:47+05:30 (merged): src-sdk-modelrequests: merged PR #3 into main of PushpenderIndia/gulaam-target
- 2026-12-22 21:05:57+05:30 (pick): Scout picks the next victim (src-low-transport): selected src/low/transport.ts: score 1680, 3 files skipped as quarantined or finished
- 2026-12-22 21:15:57+05:30 (merged): src-low-transport: merged PR #4 into main of PushpenderIndia/gulaam-target
- 2026-12-22 21:35:57+05:30 (pick): Scout picks the next victim (src-sdk-assets): selected src/sdk/assets.ts: score 1209, 4 files skipped as quarantined or finished
- 2026-12-22 21:39:01+05:30 (quarantined): src-sdk-assets: src/sdk/assets.ts quarantined and will not be retried: tirion-failed: exit_1:incomplete
- 2026-12-22 22:05:57+05:30 (pick): Scout picks the next victim (src-sdk-jobs): selected src/sdk/jobs.ts: score 792, 5 files skipped as quarantined or finished
- 2026-12-22 22:12:22+05:30 (merged): src-sdk-jobs: merged PR #5 into main of PushpenderIndia/gulaam-target
- 2026-12-22 22:35:57+05:30 (pick): Scout picks the next victim (src-sdk-client): selected src/sdk/client.ts: score 464, 6 files skipped as quarantined or finished
- 2026-12-22 22:44:19+05:30 (merged): src-sdk-client: merged PR #6 into main of PushpenderIndia/gulaam-target
- 2026-12-22 23:05:57+05:30 (pick): Scout picks the next victim (src-sdk-events): selected src/sdk/events.ts: score 208, 7 files skipped as quarantined or finished
- 2026-12-22 23:35:57+05:30 (pick): Scout picks the next victim (src-sdk-events): selected src/sdk/events.ts: score 208, 7 files skipped as quarantined or finished; resuming unfinished item (stage TESTS_WRITTEN)
- 2026-12-22 23:42:18+05:30 (refused): src-sdk-events: not merged: Sonar analysis did not complete: SonarScanner: scanner exited with code 1:
- 2026-12-23 00:05:57+05:30 (pick): Scout picks the next victim (src-low-errors): selected src/low/errors.ts: score 156, 8 files skipped as quarantined or finished
- 2026-12-23 00:20:02+05:30 (merged): src-low-errors: merged PR #8 into main of PushpenderIndia/gulaam-target
- 2026-12-23 00:35:57+05:30 (pick): Scout picks the next victim (src-sdk-modelroutes): selected src/sdk/modelRoutes.ts: score 112, 9 files skipped as quarantined or finished
- 2026-12-23 00:41:55+05:30 (merged): src-sdk-modelroutes: merged PR #9 into main of PushpenderIndia/gulaam-target
- 2026-12-23 01:05:57+05:30 (pick): Scout picks the next victim (src-sdk-exceptions): selected src/sdk/exceptions.ts: score 98, 10 files skipped as quarantined or finished
- 2026-12-23 01:12:03+05:30 (merged): src-sdk-exceptions: merged PR #10 into main of PushpenderIndia/gulaam-target
- 2026-12-23 01:35:57+05:30 (pick): Scout picks the next victim (src-low-dispatcher): selected src/low/dispatcher.ts: score 76, 11 files skipped as quarantined or finished
- 2026-12-23 01:42:16+05:30 (merged): src-low-dispatcher: merged PR #11 into main of PushpenderIndia/gulaam-target
- 2026-12-23 02:05:57+05:30 (pick): Scout picks the next victim (src-sdk-credentials): selected src/sdk/credentials.ts: score 48, 12 files skipped as quarantined or finished
- 2026-12-23 02:12:37+05:30 (merged): src-sdk-credentials: merged PR #12 into main of PushpenderIndia/gulaam-target
- 2026-12-23 02:34:19+05:30 (end): The shift clocks out.

## Pull requests opened

| PR | Title | Outcome | Kill-rate | Sonar verdict |
| --- | --- | --- | --- | --- |
| [#1](https://github.com/PushpenderIndia/gulaam-target/pull/1) | Tests for src/sdk/models.ts | Merged | 82.69% | Gate passed (verdict text is not in the log) |
| [#2](https://github.com/PushpenderIndia/gulaam-target/pull/2) | Tests for src/sdk/realtime.ts | Merged | 78.46% | Sonar gate OK with 0 new issues |
| [#3](https://github.com/PushpenderIndia/gulaam-target/pull/3) | Tests for src/sdk/modelRequests.ts | Merged | 79.17% | Sonar gate OK with 0 new issues |
| [#4](https://github.com/PushpenderIndia/gulaam-target/pull/4) | Tests for src/low/transport.ts | Merged | 90.07% | Sonar gate OK with 0 new issues |
| [#5](https://github.com/PushpenderIndia/gulaam-target/pull/5) | Tests for src/sdk/jobs.ts | Merged | 88.34% | Sonar gate OK with 0 new issues |
| [#6](https://github.com/PushpenderIndia/gulaam-target/pull/6) | Tests for src/sdk/client.ts | Merged | 85.49% | Sonar gate OK with 0 new issues |
| [#7](https://github.com/PushpenderIndia/gulaam-target/pull/7) | Tests for src/sdk/events.ts | Refused to merge | 98.59% | Not passed: Sonar analysis did not complete: SonarScanner: scanner exited with code 1: |
| [#8](https://github.com/PushpenderIndia/gulaam-target/pull/8) | Tests for src/low/errors.ts | Merged | 87.86% | Sonar gate OK with 0 new issues |
| [#9](https://github.com/PushpenderIndia/gulaam-target/pull/9) | Tests for src/sdk/modelRoutes.ts | Merged | 95.35% | Sonar gate OK with 0 new issues |
| [#10](https://github.com/PushpenderIndia/gulaam-target/pull/10) | Tests for src/sdk/exceptions.ts | Merged | 87.84% | Sonar gate OK with 0 new issues |
| [#11](https://github.com/PushpenderIndia/gulaam-target/pull/11) | Tests for src/low/dispatcher.ts | Merged | 98.08% | Sonar gate OK with 0 new issues |
| [#12](https://github.com/PushpenderIndia/gulaam-target/pull/12) | Tests for src/sdk/credentials.ts | Merged | 97.12% | Sonar gate OK with 0 new issues |

## Refused to merge / Quarantined

### Refused to merge

- **src/sdk/events.ts** (Refused to merge, item src-sdk-events, PR [#7](https://github.com/PushpenderIndia/gulaam-target/pull/7))
  - Why: Sonar analysis did not complete: SonarScanner: scanner exited with code 1:
  - Sonar: Not passed: Sonar analysis did not complete: SonarScanner: scanner exited with code 1:

### Quarantined

- **src/sdk/assets.ts** (Quarantined, item src-sdk-assets, PR none)
  - Why: tirion-failed: exit_1:incomplete
  - Sonar: No PR, so no Sonar verdict
  - Target changes were reverted and the file will not be retried.

## Crash resilience

- Restarts: 0
- Steps skipped via checkpoint: 0
- Resumed from a checkpoint after an interruption: 0
- Duplicate effects: 0 (of 64 journal entries)
- Truncated-line recovery markers in the effects journal: 0

## Tirion and model efficiency

- Invocations: 14 (retries: 1, not successful: 1)
- Exit classifications: incomplete 1, success 13
- Provider requests: 145
- Tokens: 7249090 in, 185014 out
- Approximate Tirion wall time (gaps between log lines): 27m 16s
  - src-sdk-realtime round 1: about 4m 6s
  - src-sdk-modelrequests round 1: about 5m 36s
  - src-low-transport round 1: about 2m 33s
  - src-sdk-assets round 1: about 3m 3s
  - src-sdk-jobs round 1: about 2m 6s
  - src-sdk-client round 1: about 3m 12s
  - src-sdk-events round 1: about 48s
  - src-sdk-events round 2: about 1m 19s
  - src-sdk-events round 1: about 0s
  - src-low-errors round 1: about 1m 29s
  - src-sdk-modelroutes round 1: about 57s
  - src-sdk-exceptions round 1: about 32s
  - src-low-dispatcher round 1: about 52s
  - src-sdk-credentials round 1: about 43s

## Omega traces

- Spans: 61
- Total duration: 2h 19m
- Median duration: 1m 11s
  - chain tirion.invoke: 14 spans, total 30m 53s, median 1m 48s
  - tool sonar.gate: 11 spans, total 8.2 s, median 777 ms
  - tool sonar.scan: 23 spans, total 29m 21s, median 1m 10s
  - tool stryker.run: 13 spans, total 1h 18m, median 3m 19s

## Log integrity

- Log lines: 367
- SHA-256: d1257445e1379c607ca9a087bb318d1cdf10de4088e670bc2d7d272532146767
- Final: matches the log on disk.
- Gulaam build: 8e2e713f3ac0664334fc395714d73125ed3cc886, Node v22.22.2, pid 71038

## Data problems

- night-shift.log: 22 unreadable entries, counted here and not used. First seen: " ❯ src/sdk/jobs.test.ts (61 tests \| 2 failed) 3216ms"; " × events() clamps an absurd SSE 429 Retry-After to MAX_RECONNECT_PAUSE_MS, instead of pausing …"; " × events() stops promptly when its AbortSignal aborts during the reconnect pause 61ms"

Generated 2026-12-22T21:04:19.879Z from saved state in runs/ alone: no model calls, nothing edited or backfilled.

