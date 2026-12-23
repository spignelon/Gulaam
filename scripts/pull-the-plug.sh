#!/usr/bin/env bash
# pull-the-plug.sh: kill -9 Gulaam in the middle of an item in demo mode, restart it, and assert crash safety.
#
# Usage: bash scripts/pull-the-plug.sh [--fresh] [MARKER_REGEX]
#
#   --fresh        Delete runs/demo/ before starting. This is the ONLY deletion the script ever does, it happens once at
#                  the very start, and only with this flag. Without it, an existing runs/demo/ is reused, and the
#                  script only counts log lines that appear after it starts.
#   MARKER_REGEX   Extended regex (grep -E) on runs/demo/night-shift.log that means "an item is mid-job".
#                  Default: the handoff TestForge logs once the tests are committed, right before the mutation check:
#                  "[TESTFORGE] item=<id> -> [MUTATIONJUDGE] tests round N ...; run the mutation check".
#
# Environment:
#   PULL_THE_PLUG_TIMEOUT   Seconds to wait for each phase (marker, restart run). Default 1200.
#
# What it does: runs `npm run demo` (real pipeline, RUN_MODE=local, needs Tirion and a model), waits for the marker,
# sends SIGKILL to the node process whose pid the shift manifest records (not npm), restarts `npm run demo` and waits for
# it to stop. It never edits, truncates or rewrites a log. Then it prints PASS/FAIL for:
#   (a) the log shows the restart (shift resumed) and the Omega resume (or skipped (checkpoint)) lines;
#   (b) no step that finished before the kill ran again (tirion rounds, commits, branch set-up);
#   (c) every key in runs/demo/effects.jsonl appears exactly once;
#   (d) no tirion / stryker / vitest process of the first run is still alive (the restart's orphan reaper killed them).
# Exit status is non-zero when any assertion fails or a phase times out.

set -euo pipefail

FRESH=0
if [[ "${1:-}" == "--fresh" ]]; then
  FRESH=1
  shift
fi
MARKER="${1:-\\[MUTATIONJUDGE\\] tests round [0-9]}"
TIMEOUT="${PULL_THE_PLUG_TIMEOUT:-1200}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source=scripts/plug-repeats.sh
source "$ROOT/scripts/plug-repeats.sh"
DEMO_DIR="runs/demo"
LOG="$DEMO_DIR/night-shift.log"
MANIFEST="$DEMO_DIR/shift-manifest.json"
EFFECTS="$DEMO_DIR/effects.jsonl"
CHILDREN="$DEMO_DIR/children.json"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/gulaam-pull-the-plug.XXXXXX")"
FAILURES=0

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAILURES=$((FAILURES + 1)); }
info() { printf 'INFO  %s\n' "$1"; }
die() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }

if [[ "$FRESH" -eq 1 ]]; then
  info "--fresh: deleting $DEMO_DIR before starting"
  rm -rf "$DEMO_DIR"
fi

count_matches() {
  if [[ -f "$LOG" ]]; then
    grep -Ec -- "$1" "$LOG" || true
  else
    echo 0
  fi
}

manifest_pid() {
  [[ -f "$MANIFEST" ]] || return 0
  grep -Eo '"pid": *[0-9]+' "$MANIFEST" | grep -Eo '[0-9]+$' | head -n 1 || true
}

is_gulaam_node() {
  local pid="$1" cmd
  kill -0 "$pid" 2>/dev/null || return 1
  cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
  [[ "$cmd" == *"src/index.ts"* ]]
}

# --- phase 1: first run, up to the marker -----------------------------------------------------------------------
BASELINE="$(count_matches "$MARKER")"
START_LINES=0
[[ -f "$LOG" ]] && START_LINES="$(wc -l <"$LOG" | tr -d ' ')"
info "first run: npm run demo (output: $WORK/run1.out); waiting for /$MARKER/ (baseline $BASELINE)"
npm run demo >"$WORK/run1.out" 2>&1 &
NPM1=$!

deadline=$((SECONDS + TIMEOUT))
while (( $(count_matches "$MARKER") <= BASELINE )); do
  if ! kill -0 "$NPM1" 2>/dev/null; then
    RUN1_STATUS=0
    wait "$NPM1" || RUN1_STATUS=$?
    info "the first run exited with status $RUN1_STATUS before the marker; the last 20 lines of $WORK/run1.out:"
    tail -n 20 "$WORK/run1.out" | sed 's/^/      /' || true
    die "the first run exited before the marker appeared (full output: $WORK/run1.out)"
  fi
  if (( SECONDS >= deadline )); then
    kill -0 "$NPM1" 2>/dev/null && info "timed out; leaving the first run alone"
    die "timed out after ${TIMEOUT}s waiting for the marker"
  fi
  sleep 0.2
done

# --- kill -9 the node process, not npm -------------------------------------------------------------------------
NODE_PID="$(manifest_pid)"
if [[ -z "$NODE_PID" ]] || ! is_gulaam_node "$NODE_PID"; then
  die "the manifest pid '${NODE_PID:-none}' is not a live Gulaam node process; refusing to kill anything"
fi
# What the first run had running, from its own pid registry (read-only), for assertion (d).
CHILD_PIDS=""
if [[ -f "$CHILDREN" ]]; then
  CHILD_PIDS="$(grep -Eo '"pid": *[0-9]+' "$CHILDREN" | grep -Eo '[0-9]+$' || true)"
fi
info "marker seen; kill -9 node pid $NODE_PID (children recorded: ${CHILD_PIDS:-none})"
kill -9 "$NODE_PID"
wait "$NPM1" 2>/dev/null || true
PRE_LINES="$(wc -l <"$LOG" | tr -d ' ')"
info "log had $PRE_LINES lines at the kill"

# --- phase 2: restart and wait for it to stop ------------------------------------------------------------------
info "restart: npm run demo (output: $WORK/run2.out)"
npm run demo >"$WORK/run2.out" 2>&1 &
NPM2=$!
deadline=$((SECONDS + TIMEOUT))
while kill -0 "$NPM2" 2>/dev/null; do
  if (( SECONDS >= deadline )); then
    die "the restarted run did not stop within ${TIMEOUT}s (see $WORK/run2.out)"
  fi
  sleep 1
done
RUN2_STATUS=0
wait "$NPM2" || RUN2_STATUS=$?
info "restarted run finished with exit status $RUN2_STATUS"

# Only what this script's first run logged counts as finished before the kill (earlier shifts in a reused runs/demo/ do not).
head -n "$PRE_LINES" "$LOG" | tail -n +"$((START_LINES + 1))" >"$WORK/pre.log"
tail -n +"$((PRE_LINES + 1))" "$LOG" >"$WORK/post.log"

# --- (a) restart and resume lines ------------------------------------------------------------------------------
if grep -q 'shift resumed after a restart' "$WORK/post.log"; then
  pass "(a) the log shows the shift resumed after a restart"
else
  fail "(a) no 'shift resumed after a restart' line after the kill"
fi
if grep -Eq 'resuming from Omega checkpoint|skipped \(checkpoint\)' "$WORK/post.log"; then
  pass "(a) the log shows the item resuming from its Omega checkpoint"
else
  fail "(a) no 'resuming from Omega checkpoint' or 'skipped (checkpoint)' line after the kill"
fi
if grep -q 'shift stopped:' "$WORK/post.log"; then
  pass "(a) the restarted shift reached its end"
else
  fail "(a) the restarted shift never logged 'shift stopped:'"
fi
grep '\[RECOVERY\]' "$WORK/post.log" | sed 's/^/INFO  /' || true

# --- (b) nothing that finished before the kill ran again -------------------------------------------------------
# A step is its item id plus its kind (tirion round N, commit of round N, branch created); session ids, shas and request
# counts differ on a repeat, so whole lines would never match. See scripts/plug-repeats.sh for the exact lines and the
# lines a resumed run writes legitimately (effect_already_applied, checked out existing branch, a stored Tirion result).
plug_step_ids "$WORK/pre.log" >"$WORK/pre-finished.txt"
REPEATED="$(plug_repeated_steps "$WORK/pre.log" "$WORK/post.log")"
FINISHED_COUNT="$(wc -l <"$WORK/pre-finished.txt" | tr -d ' ')"
if [[ "$FINISHED_COUNT" -eq 0 ]]; then
  fail "(b) no finished step was logged before the kill, so there is nothing to compare"
elif [[ -n "$REPEATED" ]]; then
  fail "(b) steps that finished before the kill ran again:"
  printf '%s\n' "$REPEATED"
else
  pass "(b) none of the $FINISHED_COUNT steps finished before the kill ran again"
fi

# --- (c) every effect key once ---------------------------------------------------------------------------------
if [[ ! -f "$EFFECTS" ]]; then
  fail "(c) $EFFECTS does not exist"
else
  DUPLICATES="$(grep -Eo '"key": *"[^"]*"' "$EFFECTS" | sort | uniq -d || true)"
  KEYS="$(grep -Ec '"key": *"' "$EFFECTS" || true)"
  if [[ -n "$DUPLICATES" ]]; then
    fail "(c) effect keys that appear more than once:"
    printf '%s\n' "$DUPLICATES"
  else
    pass "(c) all $KEYS effect keys in $EFFECTS appear exactly once"
  fi
fi

# --- (d) no orphaned child of the first run -------------------------------------------------------------------
ORPHANS=""
for pid in $CHILD_PIDS; do
  if kill -0 "$pid" 2>/dev/null; then
    cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$cmd" =~ (tirion|stryker|vitest|npx) ]]; then
      ORPHANS="${ORPHANS}pid ${pid}: ${cmd}"$'\n'
    fi
  fi
done
TARGET_DIR="$ROOT/$DEMO_DIR/target"
STRAY="$(ps -axo pid=,command= | grep -F -- "$TARGET_DIR" | grep -E 'tirion|stryker' | grep -v 'grep' || true)"
if [[ -n "$ORPHANS" || -n "$STRAY" ]]; then
  fail "(d) a tirion or stryker process of the first run is still alive:"
  printf '%s%s\n' "$ORPHANS" "$STRAY"
else
  pass "(d) no orphaned tirion or stryker process is alive"
fi

printf '\nOutputs kept in %s\n' "$WORK"
if (( FAILURES > 0 )); then
  printf 'RESULT: %d assertion(s) FAILED\n' "$FAILURES"
  exit 1
fi
printf 'RESULT: all assertions PASSED\n'
