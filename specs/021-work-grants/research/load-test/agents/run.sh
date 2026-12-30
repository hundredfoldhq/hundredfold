#!/usr/bin/env bash
# The agent runs (runs.mjs) on a shared machine: under the lock every user of the real unit names takes,
# refusing to start beside state that is already there, and saying what is left afterwards.
#
#   GRANTS_LOCK=<lock file> run.sh <built checkout> <result dir> <claude runs> <opencode runs>
set -euo pipefail

: "${GRANTS_LOCK:?the lock file everyone using the real unit names on this machine holds}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
state="$(getent passwd "$(id -u)" | cut -d: -f6)/.local/state/hundredfold/grants"
mkdir -p "$2"

look() {
  echo "state folder: $(ls "$state" 2>/dev/null | tr '\n' ' ' || true)"
  echo "policies: $(ls "$state/policies" 2>/dev/null | tr '\n' ' ' || true)"
  echo "scopes: $(systemctl --user list-units --type=scope --no-legend 'hundredfold-*' 2>/dev/null | awk '{print $1}' | tr '\n' ' ')"
}

exec 9>>"$GRANTS_LOCK"
flock 9
echo "== before"
look
if ls "$state"/policies/*.json >/dev/null 2>&1; then
  echo "another gateway's policy is on this machine: not starting" >&2
  exit 1
fi
status=0
node "$here/runs.mjs" "$@" || status=$?
echo "== after"
look
exit "$status"
