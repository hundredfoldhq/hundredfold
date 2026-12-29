#!/usr/bin/env bash
set -euo pipefail

# The caller's shell usually carries its own live instance: a Hundredfold session exports
# HUNDREDFOLD_HOME, HUNDREDFOLD_PORT, HUNDREDFOLD_HOST, HUNDREDFOLD_INSTANCE and the gateway URL/token/session id.
# Those are not inert here. resolveHundredfoldHome() (packages/hundredfold/src/shared/home.ts) returns
# $HUNDREDFOLD_HOME outright and otherwise names the directory after $HUNDREDFOLD_INSTANCE, so setting
# HOME below is not enough on its own; applyGatewayEnvOverrides()
# (packages/hundredfold/src/shared/config.ts) then replaces whatever port the sandbox's own
# config.yaml declares with $HUNDREDFOLD_PORT. Inherited, they aim this script's
# create/start/stop/destroy cycle at the operator's gateway on 7777 instead of the
# throwaway sandbox. Scrub them before anything reads them. The script's own inputs --
# HUNDREDFOLD_VERIFY_* and HUNDREDFOLD_SANDBOX_HELPER -- are deliberately kept, and HUNDREDFOLD_REPO is
# exported per-command below rather than inherited.
unset HUNDREDFOLD_HOME HUNDREDFOLD_PORT HUNDREDFOLD_HOST HUNDREDFOLD_INSTANCE HUNDREDFOLD_GATEWAY_URL HUNDREDFOLD_GATEWAY_TOKEN HUNDREDFOLD_SESSION_ID HUNDREDFOLD_SESSION_CAPABILITY
eval "$(node "$(dirname "${BASH_SOURCE[0]}")/legacy-names.mjs" unset HOME PORT HOST INSTANCE GATEWAY_URL GATEWAY_TOKEN SESSION_ID SESSION_CAPABILITY)" # an older build's shell exports the old names, and a new build adopts them

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HELPER="${HUNDREDFOLD_SANDBOX_HELPER:-$REPO/scripts/hundredfold-sandbox.sh}"
PORT="${HUNDREDFOLD_VERIFY_PORT:-8060}"
TMP_BASE="${HUNDREDFOLD_VERIFY_TMP_ROOT:-/tmp}"
INSTANCE="tabs-verification"

PNPM_BIN="$(command -v pnpm || true)"
if [[ -z "$PNPM_BIN" ]]; then echo "pnpm is required" >&2; exit 2; fi
NODE_BIN="${HUNDREDFOLD_VERIFY_NODE_BIN:-$(dirname "$PNPM_BIN")/node}"
if [[ ! -x "$NODE_BIN" ]]; then echo "Node beside pnpm not found: $NODE_BIN" >&2; exit 2; fi
export PATH="$(dirname "$NODE_BIN"):$PATH"

if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 8060 )) || [[ "$PORT" == "7777" || "$PORT" == "7788" ]]; then
  echo "HUNDREDFOLD_VERIFY_PORT must be an integer at or above 8060 and cannot be 7777 or 7788" >&2
  exit 2
fi
if [[ ! -x "$HELPER" ]]; then echo "Sandbox helper not found: $HELPER" >&2; exit 2; fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "Candidate port $PORT is already in use" >&2
  exit 2
fi


VERIFY_ROOT="$(mktemp -d "$TMP_BASE/hundredfold-tabs.XXXXXX")"
HOST_HOME="$VERIFY_ROOT/host"
SANDBOX_HOME="$HOST_HOME/.hundredfold-$INSTANCE"
ARTIFACTS="$SANDBOX_HOME/sandbox-artifacts/tabs"
RETAIN_DIR="${HUNDREDFOLD_VERIFY_RETAIN_DIR:-}"
BASE_URL="http://127.0.0.1:$PORT"
STARTED=0

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$RETAIN_DIR" && -d "$ARTIFACTS" ]]; then
    mkdir -p "$RETAIN_DIR"
    cp -R "$ARTIFACTS"/. "$RETAIN_DIR"/
  fi
  if [[ "$STARTED" -eq 1 ]]; then
    env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" stop "$INSTANCE" >/dev/null 2>&1 || status=3
    for _ in {1..20}; do
      if ! lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then break; fi
      sleep 0.25
    done
    if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
      echo "Sandbox listener remains on port $PORT" >&2
      status=3
    fi
    env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" destroy "$INSTANCE" --yes >/dev/null 2>&1 || status=3
  fi
  if [[ "$VERIFY_ROOT" == "$TMP_BASE"/hundredfold-tabs.* && -d "$VERIFY_ROOT" ]]; then
    rm -rf "$VERIFY_ROOT"
  else
    echo "Refusing cleanup outside the current verification root: $VERIFY_ROOT" >&2
    status=3
  fi
  echo "Destroyed tabs sandbox and removed $VERIFY_ROOT"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$HOST_HOME"
env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" create "$INSTANCE" --port "$PORT" --build --seed
# The chats the journey opens are the chat-grid-drop seed's (its helpers find them by title).
"$NODE_BIN" "$REPO/scripts/seed-chat-grid-drop.mjs" "$SANDBOX_HOME" "$REPO"
# Notes is off by default; the journey visits it as a tab, so this sandbox turns it on in its own config.
SANDBOX_CONFIG="$SANDBOX_HOME/config.yaml" "$NODE_BIN" -e '
const fs = require("node:fs")
const file = process.env.SANDBOX_CONFIG
const lines = fs.readFileSync(file, "utf8").split(/\r?\n/)
const at = lines.findIndex((line) => /^gateway:\s*$/.test(line))
if (at < 0) { console.error("Sandbox config.yaml has no gateway section"); process.exit(1) }
const indent = (lines[at + 1] ?? "").match(/^\s*/)[0] || "  "
const set = lines.findIndex((line, index) => index > at && /^\s+notesEnabled:/.test(line))
if (set > at) lines[set] = lines[set].replace(/notesEnabled:.*/, "notesEnabled: true")
else lines.splice(at + 1, 0, `${indent}notesEnabled: true`)
fs.writeFileSync(file, lines.join("\n"))'

# The sandbox must be bound by its own config.yaml, checked before the daemon reads it. This
# is the other half of the scrub at the top: if an inherited HUNDREDFOLD_PORT ever slips past it,
# applyGatewayEnvOverrides() would silently rebind the gateway away from $PORT and the run
# would be aimed somewhere nobody chose.
CONFIGURED_PORT="$(SANDBOX_CONFIG="$SANDBOX_HOME/config.yaml" "$NODE_BIN" -e '
const fs = require("node:fs")
let inGateway = false
for (const line of fs.readFileSync(process.env.SANDBOX_CONFIG, "utf8").split(/\r?\n/)) {
  if (/^gateway:\s*$/.test(line)) { inGateway = true; continue }
  if (inGateway && /^\S/.test(line)) break
  const match = inGateway ? line.match(/^\s+port:\s*(\d+)\s*$/) : null
  if (match) { process.stdout.write(match[1]); process.exit(0) }
}
process.exit(1)')"
if [[ "$CONFIGURED_PORT" != "$PORT" ]]; then
  echo "Sandbox config.yaml declares gateway port ${CONFIGURED_PORT:-<none>}, expected $PORT" >&2
  exit 2
fi
echo "Sandbox config.yaml declares gateway port $CONFIGURED_PORT before start"

STARTED=1
env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" start "$INSTANCE"

export HUNDREDFOLD_VERIFY_HOME="$SANDBOX_HOME"
export HUNDREDFOLD_VERIFY_BASE_URL="$BASE_URL"
export HUNDREDFOLD_VERIFY_ARTIFACTS="$ARTIFACTS"
mkdir -p "$ARTIFACTS"

cd "$REPO"
pnpm exec playwright test --config playwright.tabs.config.ts "$@"
