# 00 — Tooling, funded model & target repo (human)

- **Status:** todo
- **Depends on:** —
- **Who:** the user. Agents must not attempt this; they may only help verify.
- **Plan reference:** plan.md §3, §4

## Goal
The machine, the model quota, and the target codebase are ready, so nothing blocks the 6.5 h shift later.

## Checklist
- [ ] `node -v` >= 22.18 (note: `omega` and `tirion` were not on PATH when this board was written)
- [ ] Tirion installed (`curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`), `tirion --version` works
- [ ] **A model with enough daily quota** (see plan.md §4). One of: OpenRouter with >= $10 lifetime credit (1,000 req/day), another provider Tirion supports, or a local model (Ollama / LM Studio). `openrouter/free` at 50 req/day will *not* survive a shift
- [ ] Tirion configured for that provider (`tirion auth login --setup`; docs: https://www.tirioncode.com/docs/providers/); write down the provider profile and base model names for `.env`
- [ ] A real headless smoke test passes: `tirion --cd <some dir> --prompt "say hi" --format result-json --prompt-permission-mode fail-on-ask`
- [ ] `npm i -g @future-agi/omega` and `omega setup` done; star `future-agi/omega` on GitHub
- [ ] `gh auth status` OK
- [ ] Target: fork a small public TypeScript + Vitest repo as `gulaam-target`; clone it; `npx vitest run` passes in < 5 s; it has real untested code
- [ ] Stryker + `@stryker-mutator/vitest-runner` installed in the target and `npx stryker run -m "src/<file>.ts"` works on one file
- [ ] SonarQube Cloud: target imported, baseline scan on `main` done, coverage visible
- [ ] Target working tree clean; `TARGET_REPO_PATH` noted

## Acceptance
User confirms every box, and states the Tirion provider profile / base model names.

## Rules
The target must be a repo you are allowed to use (OSS fork or sample). No employer code.
