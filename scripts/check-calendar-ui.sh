#!/usr/bin/env bash
# Opens every calendar screen and state in a throwaway, seeded sandbox and checks each one: contrast, clipped text,
# overflow, controls under other controls, and touch targets. See "The calendar's screens" in e2e/ui-capture/README.md.
#
#   scripts/check-calendar-ui.sh <out-dir> [scene ...]
#
# Environment:
#   HUNDREDFOLD_CHECK_REPO     the built checkout to open (default: this one).
#   HUNDREDFOLD_CHECK_PORT     sandbox port, at or above 8060 (default 8071).
#   HUNDREDFOLD_CHECK_TMP      where the throwaway host home goes (default: the system's temporary directory).
#   HUNDREDFOLD_CHECK_BROWSER  chromium (default) or firefox.
#   HUNDREDFOLD_CHECK_THEMES   light,dark (default both); HUNDREDFOLD_CHECK_VIEWPORTS likewise desktop,phone.
#   HUNDREDFOLD_CHECK_HOLD     set to leave the sandbox up after the check, until Enter is pressed.
set -euo pipefail

unset HUNDREDFOLD_HOME HUNDREDFOLD_PORT HUNDREDFOLD_HOST HUNDREDFOLD_INSTANCE HUNDREDFOLD_GATEWAY_URL HUNDREDFOLD_GATEWAY_TOKEN HUNDREDFOLD_SESSION_ID HUNDREDFOLD_SESSION_CAPABILITY
eval "$(node "$(dirname "${BASH_SOURCE[0]}")/legacy-names.mjs" unset HOME PORT HOST INSTANCE GATEWAY_URL GATEWAY_TOKEN SESSION_ID SESSION_CAPABILITY)"

SCRIPT_REPO="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "${HUNDREDFOLD_CHECK_REPO:-$SCRIPT_REPO}" && pwd)"
HELPER="$SCRIPT_REPO/scripts/hundredfold-sandbox.sh"
TOOLS="$SCRIPT_REPO/e2e/ui-capture/calendar"
PORT="${HUNDREDFOLD_CHECK_PORT:-8071}"
INSTANCE="calendar-check"

OUT="${1:-}"
[[ -n "$OUT" ]] || { echo "usage: check-calendar-ui.sh <out-dir> [scene ...]" >&2; exit 2; }
shift
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
[[ -f "$REPO/packages/hundredfold/dist/web/index.html" ]] || { echo "$REPO has no web build; run pnpm build there first" >&2; exit 2; }

ROOT="$(mktemp -d "${HUNDREDFOLD_CHECK_TMP:-${TMPDIR:-/tmp}}/hundredfold-calendar-check.XXXXXX")"
HOST_HOME="$ROOT/host"
SANDBOX_HOME="$HOST_HOME/.hundredfold-$INSTANCE"
BASE_URL="http://127.0.0.1:$PORT"
sandbox() { env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" "$@"; }

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -d "$SANDBOX_HOME" ]]; then sandbox destroy "$INSTANCE" --yes >/dev/null 2>&1 || status=3; fi
  if [[ "$(basename "$ROOT")" == hundredfold-calendar-check.* && -d "$ROOT" ]]; then rm -rf "$ROOT"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$HOST_HOME"
# No engine is contacted: the run that is going hangs, and the others are answered by the seed.
printf '{"claude":{"*":"hang"}}\n' > "$ROOT/scenario.json"
printf '#!/usr/bin/env bash\nexec "%s" "%s" "$@"\n' "$(command -v node)" "$SCRIPT_REPO/scripts/fake-providers/fake-claude.mjs" > "$ROOT/claude"
chmod +x "$ROOT/claude"
export FAKE_PROVIDER_SCENARIO="$ROOT/scenario.json" FAKE_PROVIDER_LEDGER="$ROOT/ledger.jsonl" HUNDREDFOLD_CLAUDE_USAGE_API=off TZ=Europe/London

# The check holds its own clock: today at 08:00, in the calendar's zone, for the sandbox, the seed and the browser alike. Blocks are placed
# from "now", so a check that ran on the real clock gave a different answer after the hour a scene looks for (09:30, for one).
export CALENDAR_CHECK_AT="$(TZ=Europe/London date +%Y-%m-%d)T08:00:00Z"

sandbox create "$INSTANCE" --port "$PORT" --seed
node --import "$TOOLS/fake-clock.mjs" "$TOOLS/seed.mjs" config "$SANDBOX_HOME" "$REPO" "$ROOT/claude"
NODE_OPTIONS="--import $TOOLS/fake-clock.mjs --import $TOOLS/fake-google.mjs" sandbox start "$INSTANCE"
node --import "$TOOLS/fake-clock.mjs" "$TOOLS/seed.mjs" world "$SANDBOX_HOME" "$REPO" "$BASE_URL"

STATUS=0
(cd "$SCRIPT_REPO" && node "$TOOLS/check.mjs" "$SANDBOX_HOME" "$BASE_URL" "$OUT" "$@") || STATUS=$?
if [[ -n "${HUNDREDFOLD_CHECK_HOLD:-}" ]]; then
  echo "Sandbox at $BASE_URL, home $SANDBOX_HOME"
  echo "Press Enter to remove it."
  read -r _
fi
exit "$STATUS"
