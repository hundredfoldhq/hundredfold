#!/usr/bin/env bash
# Checks on the Docker emulator that the frame custom apps run in holds nothing of the shell's (docs/internals/app-frames.md):
#   1. the page itself has the bridge and the IPC, and is offered app frames;
#   2. the frame's own check finds neither in its window, and says it is ready;
#   3. a call still gets through the IPC and back.
# It needs no gateway. Run it after any update of tauri, wry or androidx.webkit: what keeps the shell out of the frame
# is how the generated web view class calls them (src-tauri/.cargo/config.toml).
#
#   APK=/path/app-universal-debug.apk ./run-app-frame-test.sh
#
# The emulator container must already be running (see packages/shell/README.md) and `npm install` must have been run in
# this directory.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
NAME=${EMULATOR_CONTAINER:-hf-emu}
APK=${APK:?set APK to the debug APK}
APP=run.hundredfold.shell

adb() { docker exec "$NAME" adb "$@"; }
drive() { ADB="docker exec $NAME adb" node "$here/drive-shell.mjs" "$1"; }
fail() { echo "FAIL: $*"; exit 1; }
expect() { # expect <what> <wanted> <expression>
  local got
  got=$(drive "$3") || fail "$1: $got"
  [ "$got" = "$2" ] || fail "$1: wanted $2, got $got"
  echo "ok: $1"
}

docker cp "$APK" "$NAME:/tmp/app.apk"
adb install -r -g /tmp/app.apk >/dev/null
adb shell am force-stop "$APP"
adb shell input keyevent 224 # wake
adb shell am start -n "$APP/.MainActivity" >/dev/null
for _ in $(seq 1 40); do drive 'document.readyState' >/dev/null 2>&1 && break; sleep 1; done

expect "the page has the bridge and the IPC" '"object object"' '`${typeof window.__HUNDREDFOLD_NATIVE__} ${typeof window.ipc}`'
expect "the page is offered app frames" 'true' 'window.__HUNDREDFOLD_NATIVE__.appFrames'
expect "the frame finds nothing of the shell's" '"hundredfold:app-frame-ready"' '(() => new Promise((resolve) => {
  const frame = document.createElement("iframe")
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals")
  const done = (said) => { clearTimeout(timer); window.removeEventListener("message", heard); frame.remove(); resolve(said) }
  const heard = (event) => { if (event.source === frame.contentWindow) done(event.data?.type) }
  const timer = setTimeout(() => done("nothing in 10 s"), 10000)
  window.addEventListener("message", heard)
  frame.src = "/app-frame.html"
  document.body.appendChild(frame)
}))()'
expect "a call goes through the IPC and back" '"boolean"' 'window.__HUNDREDFOLD_NATIVE__.credentialStoreStatus().then((status) => typeof status.persistent)'
adb shell am force-stop "$APP"
echo PASS
