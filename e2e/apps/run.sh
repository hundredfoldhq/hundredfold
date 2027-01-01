#!/usr/bin/env bash
# Runs the apps browser journeys on a throwaway gateway: its own port and temporary home, and a stand-in engine, so no
# provider is contacted. Build first (`pnpm build`), then from the repository root:
#
#   e2e/apps/run.sh [playwright arguments]
#
#   HUNDREDFOLD_APPS_PORT     port for the throwaway gateway (default 8431)
#   HUNDREDFOLD_APPS_AUTH     "on" (default) or "off": whether the gateway asks for sign-in
#   HUNDREDFOLD_APPS_HOLD     set to keep the gateway up, and print how to reach it, instead of running the specs
#   HUNDREDFOLD_VERIFY_ARTIFACTS  where screenshots go
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
# Nothing of the caller's own instance may reach the throwaway one, nor an older build's names for it.
for name in $(compgen -e | grep -E '^(HUNDREDFOLD_(HOME|PORT|HOST|INSTANCE|GATEWAY_URL|GATEWAY_TOKEN|SESSION_ID|SESSION_CAPABILITY)$|CLAUDE)' || true); do unset "$name"; done
eval "$(node "$REPO/scripts/legacy-names.mjs" unset HOME PORT HOST INSTANCE GATEWAY_URL GATEWAY_TOKEN SESSION_ID SESSION_CAPABILITY)"
PORT="${HUNDREDFOLD_APPS_PORT:-8431}"
AUTH="${HUNDREDFOLD_APPS_AUTH:-on}"
HELPER="$REPO/scripts/hundredfold-sandbox.sh"
# In the user's cache rather than a shared temporary folder, unless TMPDIR names one: the app bundler lists every folder
# above an app, and a crowded one adds seconds to each rebuild, past the two seconds an edit has to reach the page.
SCRATCH="${TMPDIR:-${XDG_CACHE_HOME:-$HOME/.cache}}"
mkdir -p "$SCRATCH"
HOST_HOME="$(mktemp -d "$SCRATCH/apps-e2e.XXXXXX")"
HOME_DIR="$HOST_HOME/.hundredfold-apps"
NODE_BIN="$(command -v node)"

mkdir -p "$HOST_HOME/bin"
# The stand-in also keeps what each engine run was given, for the specs that read the prompt and tools an agent gets.
mkdir -p "$HOST_HOME/argv"
printf '#!/bin/sh\nprintf "%%s\\0" "$@" > "%s/argv/$$.$(date +%%s%%N)"\nexec "%s" "%s" "$@"\n' "$HOST_HOME" "$NODE_BIN" "$REPO/scripts/fake-providers/fake-claude.mjs" > "$HOST_HOME/bin/claude"
chmod +x "$HOST_HOME/bin/claude"
export PATH="$HOST_HOME/bin:$PATH"

sandbox() { env HOME="$HOST_HOME" HUNDREDFOLD_REPO="$REPO" "$HELPER" "$@"; }
cleanup() {
  sandbox destroy apps --yes >/dev/null 2>&1 || true
  [[ -d "$HOME_DIR" ]] || rm -rf "$HOST_HOME"
}
trap cleanup EXIT

sandbox create apps --port "$PORT" --seed
printf '{"claudeAiOauth":{"accessToken":"fake"}}' > "$HOME_DIR/.claude-sandbox/.credentials.json"
# Written either way: a config.yaml that says nothing leaves sign-in on.
REPO="$REPO" CONFIG="$HOME_DIR/config.yaml" AUTH="$AUTH" node --input-type=module -e '
  const { pathToFileURL } = await import("node:url")
  const { patchConfigFile } = await import(pathToFileURL(process.env.REPO + "/packages/hundredfold/dist/src/shared/config-document.js").href)
  patchConfigFile(process.env.CONFIG, [{ path: ["gateway", "authRequired"], value: process.env.AUTH === "on" }])'
sandbox start apps

export HUNDREDFOLD_VERIFY_HOME="$HOME_DIR"
export HUNDREDFOLD_VERIFY_CLI="$REPO/packages/hundredfold/dist/bin/hundredfold.js"
export HUNDREDFOLD_VERIFY_URL="http://127.0.0.1:$PORT"
export HUNDREDFOLD_VERIFY_HOST_HOME="$HOST_HOME"

if [[ -n "${HUNDREDFOLD_APPS_HOLD:-}" ]]; then
  echo "HOLD home=$HOME_DIR url=$HUNDREDFOLD_VERIFY_URL host_home=$HOST_HOME"
  while [[ -d "$HOME_DIR" && ! -f "$HOST_HOME/release" ]]; do sleep 2; done
else
  cd "$REPO" && npx playwright test -c playwright.apps.config.ts "$@"
fi
