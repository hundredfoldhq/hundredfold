#!/usr/bin/env bash
# Screenshots of the web UI from a throwaway, seeded sandbox, for before/after
# evidence on pull requests. See e2e/ui-capture/README.md.
#
#   scripts/capture-ui.sh <out-dir> [screen ...]
#
# Environment:
#   HUNDREDFOLD_CAPTURE_REPO   the built checkout to photograph (default: this one). Point it at a
#                       worktree of the base branch for the "before" set.
#   HUNDREDFOLD_CAPTURE_PORT   sandbox port, at or above 8060 (default 8062).
#   HUNDREDFOLD_CAPTURE_TMP    where the throwaway host home goes (default /tmp).
#   HUNDREDFOLD_CAPTURE_NODE   node binary (default: the one beside pnpm).
#   HUNDREDFOLD_CAPTURE_BROWSER firefox (default) or chromium; use the same one for before and after.
#   HUNDREDFOLD_CAPTURE_KEEP_DRI set to leave /dev/dri visible to Chromium (see below).
#   HUNDREDFOLD_CAPTURE_TOOL    the script in e2e/ui-capture to run against the sandbox: capture.mjs
#                        (default), perf.mjs (scroll frame times) or blur-count.mjs.
#   HUNDREDFOLD_CAPTURE_MESSAGES pad the chat to this many messages (perf.mjs wants a long transcript).
set -euo pipefail

unset HUNDREDFOLD_HOME HUNDREDFOLD_PORT HUNDREDFOLD_HOST HUNDREDFOLD_INSTANCE HUNDREDFOLD_GATEWAY_URL HUNDREDFOLD_GATEWAY_TOKEN HUNDREDFOLD_SESSION_ID HUNDREDFOLD_SESSION_CAPABILITY
eval "$(node "$(dirname "${BASH_SOURCE[0]}")/legacy-names.mjs" unset HOME PORT HOST INSTANCE GATEWAY_URL GATEWAY_TOKEN SESSION_ID SESSION_CAPABILITY)" # an older build's shell exports the old names, and a new build adopts them

SCRIPT_REPO="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "${HUNDREDFOLD_CAPTURE_REPO:-$SCRIPT_REPO}" && pwd)"
HELPER="$SCRIPT_REPO/scripts/hundredfold-sandbox.sh"
CAPTURE_DIR="$SCRIPT_REPO/e2e/ui-capture"
PORT="${HUNDREDFOLD_CAPTURE_PORT:-8062}"
TMP_BASE="${HUNDREDFOLD_CAPTURE_TMP:-/tmp}"
INSTANCE="ui-capture"

OUT="${1:-}"
[[ -n "$OUT" ]] || { echo "usage: capture-ui.sh <out-dir> [screen ...]" >&2; exit 2; }
shift
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

PNPM_BIN="$(command -v pnpm || true)"
NODE_BIN="${HUNDREDFOLD_CAPTURE_NODE:-${PNPM_BIN:+$(dirname "$PNPM_BIN")/node}}"
[[ -n "$NODE_BIN" && -x "$NODE_BIN" ]] || { echo "set HUNDREDFOLD_CAPTURE_NODE to a node binary" >&2; exit 2; }
export PATH="$(dirname "$NODE_BIN"):$PATH"

if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 8060 )) || [[ "$PORT" == "7777" || "$PORT" == "7788" ]]; then
  echo "HUNDREDFOLD_CAPTURE_PORT must be an integer at or above 8060 and cannot be 7777 or 7788" >&2
  exit 2
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "port $PORT is already in use" >&2
  exit 2
fi
[[ -f "$REPO/packages/hundredfold/dist/web/index.html" ]] || { echo "$REPO has no web build; run pnpm build there first" >&2; exit 2; }

ROOT="$(mktemp -d "$TMP_BASE/hundredfold-ui-capture.XXXXXX")"
HOST_HOME="$ROOT/host"
SANDBOX_HOME="$HOST_HOME/.hundredfold-$INSTANCE"
BASE_URL="http://127.0.0.1:$PORT"
STARTED=0

cleanup() {
  local status=$?
  trap - EXIT
  if [[ "$STARTED" -eq 1 ]]; then
    env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" stop "$INSTANCE" >/dev/null 2>&1 || status=3
    env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" destroy "$INSTANCE" --yes >/dev/null 2>&1 || status=3
  fi
  if [[ "$ROOT" == "$TMP_BASE"/hundredfold-ui-capture.* && -d "$ROOT" ]]; then rm -rf "$ROOT"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$HOST_HOME"
env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" create "$INSTANCE" --port "$PORT" --seed
# The org screens need the seeded org; every other screen keeps its fixtures unchanged.
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && { [[ $# -eq 0 ]] || printf '%s\n' "$@" | grep -Eq '^(org-|chat-new)'; }; then
  export HUNDREDFOLD_CAPTURE_SEED_ORG=1
fi
# Skills, cron and notes screens read their own fixtures (seed-pages.mjs), written the same way.
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && { [[ $# -eq 0 ]] || printf '%s\n' "$@" | grep -Eq '^(skills|skill-detail|cron|cron-detail|notes|notes-editor|notes-tabs|notes-phone-tabs|hooks)$'; }; then
  export HUNDREDFOLD_CAPTURE_SEED_PAGES=1
fi
# The Cron page's repeating Todos that start an agent need the calendar on, the seeded org (whom they start), the cron fixtures and the series (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^cron-series$'; then
  export HUNDREDFOLD_CAPTURE_SEED_PAGES=1 HUNDREDFOLD_CAPTURE_SEED_ORG=1 HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_CRON_SERIES=1
fi
# The personal-board screens read the operator's personal board, made and filled through the API (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^personal-'; then
  export HUNDREDFOLD_CAPTURE_SEED_PERSONAL=1
fi
# The calendar screens read a sandbox with the calendar on (seed-calendar.mjs), every other screen one with it switched off.
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^calendar-(side|side-narrow|tab|phone|more|settings|member-settings|owner|owner-kept|settings-operator|settings-operator-confirm|settings-operator-confirmed|settings-bring-over|settings-bring-over-dialog|settings-bring-over-unfinished|other-owner|settings-limits|settings-no-limit|settings-limit-reached|settings-runs-off|member-limits|member-settings-spend|repeating-empty)$|^calendar-grid-|^look-|^msg-calendar-'; then
  if printf '%s\n' "$@" | grep -qx 'calendar-off'; then
    echo "capture-ui: calendar-off needs the calendar switched off; name it in a run of its own" >&2
    exit 2
  fi
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1
fi
# The grid screens add a fortnight of planned work and each kind of blocked time to that sandbox (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^calendar-grid-'; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_GRID=1
fi
# The preferred time's screens add Todos walked around lunchtime to the grid's fortnight (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^calendar-preferred-week$'; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_GRID=1 HUNDREDFOLD_CAPTURE_SEED_PREFERRED=1
fi
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^calendar-preferred-editor$'; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1
fi
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^todo-preferred-time$'; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_PREFERRED=1
fi
# The repeat screens add repeating Todos, and the day's work the planner fits around them, to that sandbox (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^calendar-repeat-(week|day|phone)$'; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_REPEATS=1
fi
# The Planned line's screens read a Todo planned over three days, one with no plan and one a repeating Todo made (seed.mjs).
if [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" =~ ^(planned|repeat)-live\.mjs$ ]] || { [[ "${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" == "capture.mjs" ]] && printf '%s\n' "$@" | grep -Eq '^todo-planned-'; }; then
  export HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_SEED_PLANNED=1
fi
"$NODE_BIN" "$CAPTURE_DIR/seed.mjs" db "$SANDBOX_HOME" "$REPO"
STARTED=1
env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" start "$INSTANCE"
"$NODE_BIN" "$CAPTURE_DIR/seed.mjs" api "$SANDBOX_HOME" "$BASE_URL" "$REPO"

# Headless Chromium renders in software, but its GPU process still opens /dev/dri. On a host whose
# GPU driver is wedged that open blocks in the kernel, and the page's main thread then waits on the
# GPU process forever (any canvas drawing, WebGL or screenshot hangs). Hiding the device node makes
# Chromium fall back to software cleanly, so run it with an empty /dev/dri when bwrap is available.
RUN=()
if [[ "${HUNDREDFOLD_CAPTURE_BROWSER:-firefox}" == "chromium" && -z "${HUNDREDFOLD_CAPTURE_KEEP_DRI:-}" && -e /dev/dri ]]; then
  if command -v bwrap >/dev/null 2>&1; then
    RUN=(bwrap --dev-bind / / --tmpfs /dev/dri)
  else
    echo "capture-ui: bwrap not found; Chromium keeps /dev/dri and may hang on a host with a wedged GPU driver" >&2
  fi
fi

cd "$SCRIPT_REPO"
${RUN[@]+"${RUN[@]}"} "$NODE_BIN" "$CAPTURE_DIR/${HUNDREDFOLD_CAPTURE_TOOL:-capture.mjs}" "$SANDBOX_HOME" "$BASE_URL" "$OUT" "$@"
