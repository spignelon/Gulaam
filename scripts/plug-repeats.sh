#!/usr/bin/env bash
# plug-repeats.sh: the comparison behind assertion (b) of pull-the-plug.sh. Works with macOS bash 3.2 and BSD or GNU tools.
#
# Usage: bash scripts/plug-repeats.sh PRE_LOG POST_LOG       (or: source it and call plug_repeated_steps PRE POST)
#
# A step is identified by its item id and its kind, never by the whole line, because a repeated step logs a new
# session id, commit sha or request count:
#   <item> tirion round N      from "[TESTFORGE] item=<id> tirion round N success|failed ..."
#   <item> commit round N      from "[TESTFORGE] item=<id> -> [MUTATIONJUDGE] tests round N committed <sha>; ..."
#   <item> branch created      from "[BRANCH_READY] item=<id> created branch ..."
# Lines a resumed run writes legitimately are not steps: "effect_already_applied ...", "checked out existing branch ...",
# "tests round N already committed or unchanged", and a "tirion round N ..." line that directly follows
# "effect_already_applied key=<id>:tirion:rN" (or "effect_already_applied tirion round N ...") for the same item (the
# stored result is reported again and Tirion is not called).
#
# plug_repeated_steps prints every step of POST_LOG that PRE_LOG already finished (one line each, empty when none).
# Run as a command it exits 1 when it printed something.

# plug_step_ids LOG: one identity per finished step, in log order.
plug_step_ids() {
  awk '
    function number_after(text, marker,   rest) {
      rest = text
      sub(marker, "", rest)
      sub(/[^0-9].*$/, "", rest)
      return rest
    }
    {
      if (!match($0, /\[[A-Z_]+\] item=[^ ]+/)) next
      head = substr($0, RSTART, RLENGTH)
      msg = substr($0, RSTART + RLENGTH + 1)
      split(head, parts, " item=")
      stage = parts[1]
      id = parts[2]
      if (msg ~ /^effect_already_applied key=.*:tirion:r[0-9]+/) {
        reused[id] = number_after(msg, "^.*:tirion:r")
        next
      }
      if (msg ~ /^effect_already_applied tirion round [0-9]+/) {
        reused[id] = number_after(msg, "^effect_already_applied tirion round ")
        next
      }
      skip = (id in reused) ? reused[id] : ""
      delete reused[id]
      if (stage == "[TESTFORGE]" && msg ~ /^tirion round [0-9]+ (success|failed)/) {
        n = number_after(msg, "^tirion round ")
        if (n != skip) print id " tirion round " n
      } else if (stage == "[TESTFORGE]" && msg ~ /^[^[]*\[MUTATIONJUDGE\] tests round [0-9]+ committed /) {
        print id " commit round " number_after(msg, "^.*tests round ")
      } else if (stage == "[BRANCH_READY]" && msg ~ /^created branch /) {
        print id " branch created"
      }
    }
  ' "$1"
}

plug_repeated_steps() {
  local pre_ids
  pre_ids="$(mktemp "${TMPDIR:-/tmp}/gulaam-plug-ids.XXXXXX")"
  plug_step_ids "$1" >"$pre_ids"
  plug_step_ids "$2" | grep -Fxf "$pre_ids" || true
  rm -f "$pre_ids"
  return 0
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [[ $# -ne 2 ]]; then
    echo "usage: plug-repeats.sh PRE_LOG POST_LOG" >&2
    exit 2
  fi
  repeats="$(plug_repeated_steps "$1" "$2")"
  if [[ -n "$repeats" ]]; then
    printf '%s\n' "$repeats"
    exit 1
  fi
fi
