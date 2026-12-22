#!/usr/bin/env bash
# Retakes the screenshots and the clip the README, the docs and the landing page use, from a throwaway instance of an
# invented company. See e2e/site-shots/README.md.
#
#   scripts/site-screenshots.sh <out-dir> [shot ...]
#
#   HUNDREDFOLD_SHOTS_PORT   first of the eight ports used, at or above 8060 (default 8091): an instance and its stand-in speech for each theme,
#                            in the morning and in the evening
#   HUNDREDFOLD_SHOTS_THEME  light or dark, to take only that one, on one instance
#   HUNDREDFOLD_SHOTS_TMP    where the throwaway home goes (default: the system's temporary directory)
#   HUNDREDFOLD_SHOTS_HOLD   set to leave the instance up afterwards, until Enter is pressed (or the file it names is removed)
set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
# An instance inherits the shell it is started from: a coding session's account, API keys and gateway would all reach it.
# So everything runs in an environment with only what is named here.
if [[ -z "${SITE_SHOTS_CLEAN:-}" ]]; then
  exec env -i SITE_SHOTS_CLEAN=1 PATH="$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin" HOME="$HOME" SHELL=/bin/bash TERM="${TERM:-xterm-256color}" LANG=en_GB.UTF-8 TZ=Europe/London \
    HUNDREDFOLD_SHOTS_PORT="${HUNDREDFOLD_SHOTS_PORT:-8091}" HUNDREDFOLD_SHOTS_TMP="${HUNDREDFOLD_SHOTS_TMP:-${TMPDIR:-/tmp}}" \
    HUNDREDFOLD_SHOTS_HOLD="${HUNDREDFOLD_SHOTS_HOLD:-}" HUNDREDFOLD_SHOTS_THEME="${HUNDREDFOLD_SHOTS_THEME:-}" \
    ${PLAYWRIGHT_BROWSERS_PATH:+PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH"} bash "$SCRIPT" "$@"
fi

# Each theme, and the headline's evening apart from the morning, has an instance of its own, and they run at once.
if [[ -z "$HUNDREDFOLD_SHOTS_THEME" ]]; then
  OUT="${1:-}"
  [[ -n "$OUT" ]] || { echo "usage: site-screenshots.sh <out-dir> [shot ...]" >&2; exit 2; }
  shift
  EVENING=()
  MORNING=()
  [[ $# -gt 0 ]] || { EVENING=(headline); MORNING=(all); }
  for shot in "$@"; do if [[ "$shot" == headline ]]; then EVENING=(headline); else MORNING+=("$shot"); fi; done
  RUNS=()
  begin() { HUNDREDFOLD_SHOTS_THEME="$1" HUNDREDFOLD_SHOTS_PORT=$((HUNDREDFOLD_SHOTS_PORT + 2 * ${#RUNS[@]})) bash "$SCRIPT" "$OUT" "${@:2}" & RUNS+=("$!"); }
  for theme in light dark; do
    [[ ${#MORNING[@]} -eq 0 ]] || begin "$theme" "${MORNING[@]}"
    [[ ${#EVENING[@]} -eq 0 ]] || begin "$theme" headline
  done
  trap 'kill "${RUNS[@]}" 2>/dev/null; wait' INT TERM
  STATUS=0
  for run in "${RUNS[@]}"; do wait "$run" || STATUS=$?; done
  exit "$STATUS"
fi

THEME="$HUNDREDFOLD_SHOTS_THEME"
REPO="$(cd "$(dirname "$SCRIPT")/.." && pwd -P)"
TOOLS="$REPO/e2e/site-shots"
HELPER="$REPO/scripts/hundredfold-sandbox.sh"
PORT="$HUNDREDFOLD_SHOTS_PORT"
SPEECH_PORT=$((PORT + 1))
BASE_URL="http://127.0.0.1:$PORT"
INSTANCE="larkfield"
NODE_BIN="$(command -v node)"

OUT="${1:-}"
[[ -n "$OUT" ]] || { echo "usage: site-screenshots.sh <out-dir> [shot ...]" >&2; exit 2; }
shift
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
[[ -f "$REPO/packages/hundredfold/dist/web/index.html" ]] || { echo "no web build; run pnpm build first" >&2; exit 2; }

ROOT="$(mktemp -d "$HUNDREDFOLD_SHOTS_TMP/site-shots.XXXXXX")"
HOST_HOME="$ROOT/host"
SANDBOX_HOME="$HOST_HOME/.hundredfold-$INSTANCE"
SPEECH_PID=""
sandbox() { env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" "$@"; }

cleanup() {
  local status=$?
  trap - EXIT
  [[ -z "$SPEECH_PID" ]] || kill "$SPEECH_PID" 2>/dev/null || true
  # On a busy machine the gateway can outlast the helper's wait, so ask again before giving up on it.
  for _ in 1 2 3; do [[ ! -d "$SANDBOX_HOME" ]] || sandbox destroy "$INSTANCE" --yes >/dev/null 2>&1 || true; done
  [[ ! -d "$SANDBOX_HOME" ]] || { echo "the instance is still up; see $ROOT" >&2; exit 3; }
  if [[ "$(basename "$ROOT")" == site-shots.* && -d "$ROOT" ]]; then rm -rf "$ROOT"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$HOST_HOME" "$ROOT/bin"
# Nothing in the instance may reach a provider: only this machine answers, and usage is what the stand-in reports.
export HUNDREDFOLD_CLAUDE_USAGE_API=off
export DEMO_ROOT="$ROOT" DEMO_CLOCK_FILE="$ROOT/clock-offset" DEMO_REPO="$REPO"
export DEMO_SPEECH_WS="ws://127.0.0.1:$SPEECH_PORT" DEMO_SPEECH_KEY=stand-in
echo 0 > "$DEMO_CLOCK_FILE"
printf '#!/bin/sh\nexec "%s" --import "%s/preload.mjs" "%s/stand-in-claude.mjs" "$@"\n' "$NODE_BIN" "$TOOLS" "$TOOLS" > "$ROOT/bin/claude"
printf '#!/bin/sh\nexec "%s" --import "%s/preload.mjs" "%s/stand-in-codex.mjs" "$@"\n' "$NODE_BIN" "$TOOLS" "$TOOLS" > "$ROOT/bin/codex"
printf '#!/bin/sh\nexec "%s" "%s/packages/hundredfold/dist/bin/hundredfold.js" "$@"\n' "$NODE_BIN" "$REPO" > "$ROOT/bin/hundredfold"
chmod +x "$ROOT/bin/"*
export PATH="$ROOT/bin:$PATH"

# Starts the gateway at an instant of the company's day, so that a retake shows the same times.
company() { "$NODE_BIN" --input-type=module -e "import * as c from '$TOOLS/company.mjs'; console.log(c.$1)"; }
start_at() {
  "$NODE_BIN" -e 'require("node:fs").writeFileSync(process.argv[1], String(Date.parse(process.argv[2]) - Date.now()))' "$DEMO_CLOCK_FILE" "$1"
  NODE_OPTIONS="--require $REPO/scripts/verify-fallback-chains/network-guard.cjs --import $TOOLS/preload.mjs" sandbox start "$INSTANCE"
}
seed() { "$NODE_BIN" --import "$TOOLS/preload.mjs" "$TOOLS/seed.mjs" "$1" "$SANDBOX_HOME" "$REPO" "${@:2}"; }

sandbox create "$INSTANCE" --port "$PORT"
company 'DINNER_SPOKEN' | "$NODE_BIN" -e 'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], JSON.stringify([fs.readFileSync(0, "utf8").trim()]))' "$ROOT/lines.json"
"$NODE_BIN" "$TOOLS/stand-in-speech.mjs" "$SPEECH_PORT" "$ROOT/lines.json" & SPEECH_PID=$!
seed config "$ROOT/bin/claude" "http://127.0.0.1:$SPEECH_PORT"

# Headless Chromium still opens /dev/dri, which hangs on a host with a wedged GPU driver (see e2e/ui-capture/README.md).
CHROMIUM=()
if [[ -e /dev/dri ]] && command -v bwrap >/dev/null 2>&1; then CHROMIUM=(bwrap --dev-bind / / --tmpfs /dev/dri); fi
film() { (cd "$REPO" && ${CHROMIUM[@]+"${CHROMIUM[@]}"} "$NODE_BIN" "$TOOLS/$1.mjs" "$SANDBOX_HOME" "$BASE_URL" "$OUT" "${@:2}"); }
# The headline has its hour of the day; every other shot is taken in the morning.
HEADLINE=0
MORNING=()
[[ $# -gt 0 ]] || { HEADLINE=1; MORNING=(all); }
for shot in "$@"; do if [[ "$shot" == headline ]]; then HEADLINE=1; else MORNING+=("$shot"); fi; done

STATUS=0
if [[ ${#MORNING[@]} -gt 0 ]]; then
  start_at "$(company MORNING)"
  seed day "$BASE_URL"
  film day "$THEME" "${MORNING[@]}" || STATUS=$?
  [[ -n "$HUNDREDFOLD_SHOTS_HOLD" && $HEADLINE -eq 0 ]] || sandbox stop "$INSTANCE"
fi
if [[ $HEADLINE -eq 1 ]]; then
  # Once in each size of window, each time from the same minute.
  for size in desktop close; do
    [[ "$size" == desktop ]] || sandbox stop "$INSTANCE"
    start_at "$(company DINNER_TIME)"
    seed kitchen "$BASE_URL"
    film headline "$THEME" "$size" || STATUS=$?
  done
fi

if [[ -n "$HUNDREDFOLD_SHOTS_HOLD" ]]; then
  echo "The instance is at $BASE_URL, its home $SANDBOX_HOME"
  if [[ -t 0 ]]; then echo "Press Enter to remove it."; read -r _; else touch "$HUNDREDFOLD_SHOTS_HOLD"; while [[ -e "$HUNDREDFOLD_SHOTS_HOLD" ]]; do sleep 2; done; fi
fi
exit "$STATUS"
