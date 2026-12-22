# BLOCKED

Written by Claude Code (supervisor) during autopilot Bootstrap, 2026-12-22 (IST ~01:10).

## B1: Model not chosen; dev quota too small (Bootstrap steps 5 and 9), re-checked after b20f2ed

- Free models are now allowed (AUTOPILOT b20f2ed). Live quota for the session's `OPENROUTER_API_KEY`: `free_model_daily_requests {used: 0, limit: 50, remaining: 50}`, `total_credits: 0`.
- The kickoff still lacks `BASE_MODEL`, `DEV_SERVICE`, `DEV_BASE_MODEL`. Step 5: do not pick a model silently.
- Shift budget: with 50/day, `affordableItems = floor(50 × QUOTA_SAFETY / (2 × cap + 1))` is small but likely ≥ `MIN_ITEMS_TO_START` (1) → **warn, not block**, once a model is set.
- Development: building T01–T11 with Tirion on the same 50/day (one account = one quota) would stall within the first task and eat the shift's quota. `DEV_SERVICE` needs another provider's free tier or a local model; Ollama has **no models pulled** (16 GiB RAM).
- Not set in the Claude Code environment: `TIRION_DEV_KEY`, `TIRION_SHIFT_KEY`, `SONAR_TOKEN`, `SONAR_ORG` (the OpenRouter key can be referenced as the Tirion key source without writing it anywhere).

**Needs the user:** set `BASE_MODEL` (e.g. a tool-capable `:free` id), `DEV_SERVICE` + `DEV_BASE_MODEL`, and export `SONAR_TOKEN`/`SONAR_ORG` in the shell that launches Claude Code.

## B2: Target coverage checkpoint — RESOLVED by supervisor decision

Gap criterion changed to branch < 95 % or lines < 100 % (14 files). See docs/BUILD_LOG.md. plan.md and T00 still describe line < 80 %; update them in a docs PR.

## B3: SonarQube Cloud — partly resolved (Actions secret exists; CI scan + gate check green). Still needs the user

- `SONAR_TOKEN` and `SONAR_ORG` are not in the Claude Code environment, and `SET_SECRETS: no`.
- Blocks: T00 step 7 (target baseline scan), creating the `spignelon_Gulaam` / `spignelon_gulaam-target` projects, and the Sonar step of Gulaam CI → **no PR can be merged** (AUTOPILOT: never merge with failing CI).
- **User action:** rotate the token that was pasted into chat; then in your own terminal: `gh secret set SONAR_TOKEN -R spignelon/Gulaam` (prompts for the value, hidden) and export `SONAR_TOKEN`/`SONAR_ORG` before launching Claude Code.
