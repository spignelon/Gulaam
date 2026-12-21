# AUTOPILOT — Claude Code supervises, Tirion builds

This is the operating protocol for an unattended build session. **Tirion writes every line of Gulaam's code. Claude Code is the supervisor**: it briefs Tirion, runs it, reviews its output, runs the checks, sends failures back to Tirion, opens and merges PRs, and keeps the board and build log up to date. This satisfies the hackathon rule that Tirion is the main tool, and the README discloses the arrangement honestly.

## Roles

| | Tirion (builder) | Claude Code (supervisor) |
|---|---|---|
| Writes source, tests, scripts, workflow, README text | **Yes — all of it** | **No.** Never edit files under `src/`, `tests/`, `scripts/`, `fixtures/`, `.github/`, or `README.md` itself |
| Briefs, runs, reviews | — | Writes a precise per-task brief, runs `tirion`, reads the diff critically |
| Runs `npm run typecheck && npm test`, CI, Sonar checks | Tirion runs them while working | Re-runs them independently; never trusts a self-report |
| Fixes failures | Tirion fixes, based on Claude's concrete feedback | Quotes the exact failing output back to Tirion; does not patch it itself |
| Git, PRs, merges, board status, `docs/BUILD_LOG.md` | — | Yes (these are not code) |
| Target-repo setup (T00 Part B) | — | Yes (setup, not Gulaam's code) |

If Claude Code ever writes code itself (even a one-line fix), it must say so in the PR (`Built-with: Tirion; Claude Code hand-fix: <what and why>`) and in the README disclosure. Prefer another Tirion round.

## Pre-sleep checklist (human; autopilot cannot do these)

- [ ] Claude Code is running in a permission mode that will not stop and wait for approval (for example auto mode with sensible allow rules). Otherwise it stalls on the first prompt and nothing happens overnight
- [ ] Laptop stays awake and online (`systemd-inhibit --what=sleep` around the session, or equivalent), plugged in
- [ ] **T00 Part A done**: Tirion installed and authenticated; funded or local model working; `omega` installed; `gh auth status` OK with `repo` scope; `tirion --cd <dir> --prompt "say hi" --format result-json` works
- [ ] **A separate model budget for developing Gulaam (the "dev profile").** Development rounds burn requests from the same daily quota the shift needs. Use a different provider profile (or key) for building, or leave a reserve of at least `maxItems × 82` requests for the shift (plan.md §4). Autopilot tracks `usage` from each result and stops building when the reserve would be breached
- [ ] `Gulaam` repo is **public**; SonarQube Cloud project for it exists with Automatic Analysis off; `SONAR_TOKEN` set as a GitHub Actions secret (T01 human steps)
- [ ] SonarQube Cloud connected to GitHub, and the target project created in it if it can't be created by API; `SONAR_TOKEN` exported in the shell that runs Claude Code
- [ ] A populated `.env` (all secrets and `TIRION_PROVIDER_PROFILE` for the **shift**) exists in the repo directory, gitignored; autopilot must never overwrite, print or commit it
- [ ] You have pasted the **kickoff prompt** below, with your answers in the `AUTHORIZATIONS` block

## What the kickoff authorizes, and what it never does

The user grants these by filling in `AUTHORIZATIONS` in the kickoff prompt. If an item says `no`, autopilot stops at that point and writes it to `tasks/BLOCKED.md` instead of asking.

Autopilot **may** (when authorized): fork `Comfy-Org/comfy-typescript-sdk` to the user's account as `gulaam-target` (creates a public repo); install Stryker on that fork; create branches/PRs on `Gulaam` and merge them with a merge commit after checks are green; start the real shift (T12) once its gates pass.

Autopilot **never**:
- writes to, pushes to, opens PRs on, or comments on anything under `Comfy-Org/` (`CLAUDE.md` §4.3b)
- weakens or edits the SonarQube Quality Gate, rules or exclusions to get green; suppresses findings; or merges with failing CI
- force-pushes, rewrites history on `main`, or squash-merges (merge commits only)
- edits, trims, backfills or regenerates `runs/night-shift.log`, the manifest or reports by hand. A fake log disqualifies the project
- touches the running shift in any way (see T12 protocol below)
- commits secrets, `.env`, tokens, or personal data; spends money; changes billing; posts on social media; submits the project; records the demo; fills the feedback form
- works around a block by another route (different tool, script, or subagent) when an action is denied

## Per-task loop

For each task from the board whose dependencies are `done` (do a mixed task's agent parts; its human parts go to `tasks/BLOCKED.md`; purely human tasks are skipped and logged there):

1. **Brief.** Read `CLAUDE.md`, `plan.md`, the task file. Write a Tirion brief containing: the task file path, the exact deliverables and acceptance criteria, relevant code already merged, the Omega/Tirion API facts that must be verified from installed types (not guessed), the Sonar rules in `CLAUDE.md` §4.5, and the "do not touch" list.
2. **Branch.** `git switch main && git pull && git switch -c task/<NN>-<slug>`; set the task `Status: in-progress` in the first commit.
3. **Build with Tirion.**
   ```bash
   tirion --cd "$PWD" --mode build \
     --prompt "<brief>" \
     --prompt-permission-mode fail-on-ask \
     --format result-json --result-file .build/<task>-r<N>.json \
     --timeout 1800 --max-model-requests 120 \
     [--build-provider-profile <dev-profile>]
   ```
   Parse `exit_classification`, `session_id`, `usage`. On exit `75`, wait and retry (30 s / 60 s / 120 s). On `permission_fail`, read what Tirion tried to do and either rephrase the brief or add an explicit `--allow-tool`; never switch to `auto-approve-ask`.
4. **Review critically.** Read the full diff. Check every acceptance box against evidence, not against Tirion's claims. Look for: tests that assert nothing, swallowed errors, guessed APIs, `exec` with interpolation, unused code, complexity > 12, secrets, edits outside the task's scope, anything that touches `Comfy-Org`.
5. **Verify independently.** `npm ci && npm run typecheck && npm test` plus the task's own verification commands. Capture the real output.
6. **Feed back.** If anything fails, run Tirion again with the exact failing output and the specific reviewer comments (`--resume <session_id>` to keep context). **Maximum 3 rounds per task.**
7. **PR.** Commit (imperative, < 72 chars) and push. `gh pr create` with: what changed, verification commands + results, deviations, and the trailers:
   ```
   Built-with: Tirion
   Supervised-by: Claude Code
   Tirion-session: <session_id>
   ```
8. **CI + Sonar.** Wait for CI and the SonarQube Cloud gate. Any finding or failure goes back to Tirion as a follow-up commit **on the same PR**. Do not squash; the found-and-fixed history is scored evidence.
9. **Merge** with `gh pr merge --merge --delete-branch` only when CI and the Sonar gate are green and every acceptance box is true. Then `git switch main && git pull`.
10. **Record.** Append to `docs/BUILD_LOG.md`: task, round count, Tirion `session_id`s, usage, what the reviewer sent back, what Sonar found and how it was fixed. Update `tasks/README.md` status and log table. Commit those docs via the next task's branch or a `docs/` PR.

## Stop conditions

- **3 failed rounds** on one task → mark `blocked` in `tasks/BLOCKED.md` with the evidence (exact failing output, what was tried). Continue with any task that does not depend on it; if none, stop.
- Tirion unreachable or the model quota/reserve exhausted → stop building, write the state to `tasks/BLOCKED.md`.
- Any authorization marked `no` is needed → write to `BLOCKED.md`, continue where possible.
- A Sonar failure that only a gate/rule change could fix → stop; do not touch the gate.
- Clock gates (IST): T10 (pull-the-plug) must pass by **Dec 22 ~20:00** for a daytime build, or by **Dec 23 ~08:00** if the build runs overnight. If it doesn't, stop adding features, cut to the minimum in plan.md §8, and report. Never delay the shift start past **Dec 23, 10:00 IST** to finish features.

## T12 — the real shift (only if `START_SHIFT=yes`)

Gates: T09 and T10 merged and green; `npm run preflight` passes with budget for >= 6 items; target clean; test artifacts cleared; `RUN_MODE=real`; local time <= **Dec 23, 10:00 IST** (earlier is much better; start as soon as the gates are green).

1. Clone Gulaam to a **dedicated directory** (`../gulaam-shift`) at a pinned commit on `main`, `npm ci`, then start there in tmux under `systemd-inhibit`: `tmux new -d -s gulaam 'cd ../gulaam-shift && systemd-inhibit --what=sleep npm run start'`.
2. Record the start time, PID and pinned SHA in `tasks/HANDOVER.md` (not in the shift's log).
3. **Hands off for 6.5 hours.** Claude Code may only observe read-only (`tail`, `cat`, `tmux capture-pane`, Sonar/GitHub reads). It must not send keys, answer prompts, edit anything in `../gulaam-shift` or the target repo, restart anything, or run `npm` there. Work in the *main* checkout (T11 README, docs, drafts) continues as normal, but any Tirion use then must use the **dev** profile so it cannot consume the shift's quota.
4. If the process dies before the end: do **not** quietly restart. Record the time and `tmux`/log evidence, stop, and leave the decision to the user. (A restart is a pull-the-plug event that the manifest records; whether the run still counts as continuous is the user's call. If it's before the latest-start time, a clean full re-run may be the better choice.)
5. When it ends: verify log span >= 6 h and the manifest hash, scrub secrets from `runs/`, commit `runs/` through a PR (T12 checklist), and confirm the Sonar gate is still green.

## What autopilot cannot do (still yours, tomorrow)

T13: demo video, social posts, Omega star (if not done), feedback form, and the submission on the WeMakeDevs page. Autopilot leaves drafts in `docs/submission-drafts.md` (post text, demo script with timestamps taken from the real log, feedback notes taken from `docs/BUILD_LOG.md`). It does not submit or post anything.

## Morning handover

Before ending, write `tasks/HANDOVER.md`: board status; links to merged PRs; Sonar gate state on `main`; shift start/end/state; anything in `BLOCKED.md`; the exact next human steps and the deadline (**Dec 23, 11:59 PM IST**).

---

## Kickoff prompt (paste into Claude Code, fill in the block)

```text
You are the supervisor for the Gulaam hackathon build. Read CLAUDE.md, plan.md, tasks/README.md and tasks/AUTOPILOT.md completely, then follow AUTOPILOT.md exactly.

Tirion writes all code; you do not edit source files yourself. Run the per-task loop from the lowest todo task whose dependencies are done, through T11, then prepare T12 and docs/submission-drafts.md and tasks/HANDOVER.md.

AUTHORIZATIONS (yes/no):
FORK_TARGET: yes      # fork Comfy-Org/comfy-typescript-sdk to my GitHub as gulaam-target (public)
MERGE_PRS: yes        # merge Gulaam PRs with merge commits once CI and the Sonar gate are green
START_SHIFT: yes      # start the real 6.5h shift once T09/T10 are green and preflight passes
DEV_PROVIDER_PROFILE: <Tirion provider profile used while developing Gulaam; NOT the shift's TIRION_PROVIDER_PROFILE>
SHIFT_RESERVE_REQUESTS: <requests to keep for the shift, e.g. 800>
SONAR_ORG: <your SonarQube Cloud organization key>
SONAR_GULAAM_PROJECT_KEY: <project key of the Gulaam repo in SonarQube Cloud>
SONAR_TARGET_PROJECT_KEY: <project key for gulaam-target>
LATEST_SHIFT_START: 2026-12-23T10:00+05:30

Never exceed the authorizations. When blocked, write tasks/BLOCKED.md and continue where you can. Stop and write tasks/HANDOVER.md when done or stuck.
```
