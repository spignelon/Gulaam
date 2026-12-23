# How Gulaam works

[Back to the README](../README.md)

## The four roles

```mermaid
flowchart LR
  S[Scout] --> T[TestForge] --> M[MutationJudge] --> G[Gatekeeper]
  M -- "kill-rate too low: one retry with the surviving mutants, then revert" --> Q[QUARANTINED]
  G -- "Quality Gate OK and 0 new issues" --> D[MERGED into fork main]
  G -- "anything else" --> R[REFUSED: draft PR, needs-human]
```

1. **Scout** (deterministic): asks SonarQube Cloud for uncovered files, ranks them by `(uncovered lines + uncovered conditions) x complexity`, skips generated code (`TARGET_EXCLUDE_GLOBS`), test files, quarantined files and finished items, and pulls each file's open Sonar issues.
2. **TestForge**: makes a `gulaam/harden-<slug>` branch and runs headless `tirion` as a supervised child process to write or extend tests only. It is told about the file's open Sonar issues but must never edit source files, so it does not fix them. It commits the result.
3. **MutationJudge** (deterministic): runs Vitest, then file-scoped Stryker. The kill-rate is `killed / (killed + survived + timeout)` and must be at least `MIN_MUTATION_SCORE` (default 70). If not, the concrete surviving mutants go back to Tirion for **one** retry. If it still fails, the changes are reverted and the file is quarantined in `@future-agi/omega-memory`, so it is never retried.
4. **Gatekeeper**: pushes the branch, opens a draft PR, runs the SonarQube scan itself (`@sonar/scan` through `npx`) on the PR branch, and waits for the analysis. The scanner's working files go under `runs/scannerwork`, never into the target. It merges into the fork's `main` only on Quality Gate `OK` **and** zero new issues. Otherwise the item is `REFUSED`: the PR stays a draft, labelled `needs-human`, with a comment saying why. After a merge it re-scans `main`.

Each item ends as one of:

| Outcome | Meaning |
|---|---|
| `MERGED` | Mutation-verified, Sonar gate OK, zero new issues, merged into the fork |
| `REFUSED` | Sonar gate failed, new issues, or no verdict; draft PR left for a human |
| `QUARANTINED` | Tests failed the mutation bar, or Tirion could not finish; reverted, never retried |
| `DEFERRED` | Provider connection stayed down, or Stryker timed out twice; tests stay on the local branch, nothing pushed |
| `LOCAL_ONLY` | `RUN_MODE=local`: verified tests kept on a local branch, no push, PR, scan or merge |

## How Omega is used

From `@future-agi/omega-core`, `-sdk` and `-memory` (1.9.0), in `src/`:

- **Workflow** (omega-core): `defineWorkflow`, `toolStep`, `agentStep`, `inputStep`, `outputStep`: one linear workflow per item (`src/workflow/shiftWorkflow.ts`).
- **Roles own their tools.** Scout, TestForge, MutationJudge and Gatekeeper are `agent`s (`src/workflow/roles.ts`) that each own the tool definitions of their steps (`agent.spec.tools` in Omega's registry). They are the same objects the workflow's `toolStep`s run.
- **Deterministic by design.** Every role agent also sets `deniedTools` to everything it owns, so no model is ever offered or able to call git, Stryker, the scanner or the merge; they run only as `toolStep`s. The only model call is Gatekeeper's PR-body `agentStep`. It is on when `PR_BODY_LLM` is `auto` or `on` (for `auto`, only while the live quota allows it) and the call budget has room, and it sees no tools. Otherwise, and on a refusal, a rate limit or a provider error, a deterministic template writes the body.
- **App-level APIs and tracing** (omega-sdk): `createOmega`, `agent` and `tool` come from `@future-agi/omega-sdk`. `traced(...)` spans wrap the headless Tirion invocation (`tirion.invoke`), the Stryker run (`stryker.run`), the Sonar scan (`sonar.scan`) and the gate wait (`sonar.gate`). `setTraceSink` installs a sink that appends one JSON line per span to `runs/omega/traces.jsonl` (append-only, tolerant of a truncated last line; a write failure is logged and never stops the shift). The Morning Report has an "Omega traces" section: span count, total and median duration per kind and name, or "none recorded".
- **Resume.** `createOmega(...).runWorkflow` runs each item as a thread, with `createWorkflowCheckpointer` + `FileWorkflowRunStore` (`runs/omega/workflow-runs.json`, `durability: 'sync'`) as the resume source of truth, and `FileOmegaDurableTaskJournalStore` (`runs/omega/tool-journal.json`) so a resume replays what finished. Omega 1.9.0 has no public API to resume a *failed* thread from its last checkpoint (`resumeWorkflow` and the runner's `resume` run outside the thread store and return a new run id). So `src/workflow/omegaResume.ts` sets the checkpointer's own running marker, `WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY` (exported by omega-core), on a failed record. That constant is public, but writing it from outside the checkpointer is not documented; `tests/omegaResume.test.ts` fails if it changes.
- **Call budget.** The PR-body provider is the physical provider, wrapped by `withCallBudget`, then by `createRetryingModelProvider` (that order; the reverse throws). The cap is derived from the shift (`plannedItems x (retries + 1)`), never a fixed number. `withCallBudget` comes from `@future-agi/omega-core/testing`: Omega 1.9.0 exports no model-call budget from the omega-core root, `/framework` or omega-sdk, so this is the only primitive available and it wraps the provider in production on purpose.
- `FileMemoryStore` from `@future-agi/omega-memory` holds the quarantine list (`runs/memory/`).
