# 08 — OpenRouter provider

- **Status:** todo
- **Depends on:** 02
- **Branch:** `task/08-openrouter-provider`
- **Plan reference:** PLAN.md §3; CLAUDE.md §2, §4.1

## Goal
An Omega model provider for `openrouter:openrouter/free` that cannot blow through the free-tier quota.

## Deliverables
- `src/integrations/openRouterProvider.ts`: builds the Omega provider, wraps it with `withCallBudget` **first** and `createRetryingModelProvider` **second**; exponential backoff on HTTP 429; minimum interval pacing; optional `FALLBACK_OLLAMA_MODEL` switch that logs the change once
- Read the installed Omega packages' exports/types before writing — confirm `withCallBudget` and `createRetryingModelProvider` signatures; do not guess
- Tests with a stub provider: budget enforced, 429 retried with injected clock, fallback switch logged

## Acceptance criteria
- [ ] Wrapping order is asserted by a test
- [ ] Exceeding the call budget produces a clear typed error that the workflow can turn into a deterministic-template fallback
- [ ] `OPENROUTER_API_KEY` is read from env only; never logged
- [ ] Coverage >= 80%; `npm run typecheck && npm test` pass
