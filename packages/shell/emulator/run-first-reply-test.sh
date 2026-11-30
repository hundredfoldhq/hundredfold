#!/usr/bin/env bash
# Repeated first-reply run on the Docker emulator: start voice mode, speak one short
# question, and check that the first reply of every call plays to the end on the phone
# (the client reports every segment played, the gateway never sees the first segment cut by
# a barge-in), and that the client's playback watchdog raised no false alarm. A fake
# gateway that speaks the voice contract stands in for the voice hub.
#
#   EVIDENCE_DIR=/path APK=/path/app-universal-debug.apk QUESTION_WAV=question.wav \
#   [CALLS=10] [REPLY_WAV=reply.wav] [REUSE_SESSION=1] ./run-first-reply-test.sh
#
# The emulator container must already be running (see packages/shell/README.md) and
# `npm install` must have been run in this directory. Exit status is non-zero when any call's
# first reply was not played, or when a playback_issue frame arrived.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
NAME=${EMULATOR_CONTAINER:-hf-emu}
OUT=${EVIDENCE_DIR:?set EVIDENCE_DIR}
APK=${APK:?set APK to the debug APK}
QUESTION=${QUESTION_WAV:?set QUESTION_WAV}
REPLY=${REPLY_WAV:-}
CALLS=${CALLS:-10}
PORT=${FAKE_PORT:-7791}
mkdir -p "$OUT"
SERVER_LOG="$OUT/server.jsonl"
RESULTS="$OUT/results.log"
: > "$RESULTS"

adb() { docker exec "$NAME" adb "$@"; }
say() { printf '%s  %s\n' "$(date +%T)" "$*" | tee -a "$RESULTS"; }
count() { { grep -c "\"event\":\"$1\"" "$SERVER_LOG" || true; } | head -1; }
wait_count() {
  local deadline=$(( $(date +%s) + $3 ))
  while [ "$(count "$1")" -lt "$2" ]; do
    [ "$(date +%s)" -lt "$deadline" ] || { say "TIMEOUT waiting for $1 >= $2 (have $(count "$1"))"; return 1; }
    sleep 0.3
  done
}
drive() { ADB="docker exec $NAME adb" node "$here/drive-shell.mjs" "$1"; }
cleanup() { [ -z "${SERVER_PID:-}" ] || kill "$SERVER_PID" 2>/dev/null || true; }
trap cleanup EXIT

export EMULATOR_GRPC_TOKEN
EMULATOR_GRPC_TOKEN=$(docker exec "$NAME" bash -c 'grep -h grpc.token /tmp/emulator-runtime/avd/running/pid_*.ini' | head -1 | cut -d= -f2-)

say "installing the app"
docker cp "$APK" "$NAME:/tmp/app.apk"
adb install -r -g /tmp/app.apk >/dev/null
adb shell am force-stop run.hundredfold.shell
adb shell input keyevent 224
adb logcat -c

: > "$SERVER_LOG"
node "$here/fake-voice-server.mjs" --port "$PORT" --log "$SERVER_LOG" ${REPLY:+--reply "$REPLY"} >"$OUT/server.err" 2>&1 &
SERVER_PID=$!
sleep 1
kill -0 "$SERVER_PID" 2>/dev/null || { cat "$OUT/server.err"; exit 1; }
adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null

adb shell am start -n run.hundredfold.shell/.MainActivity >/dev/null
for _ in $(seq 1 30); do drive 'document.readyState' >/dev/null 2>&1 && break; sleep 1; done
drive "(async()=>{await window.__HUNDREDFOLD_NATIVE__.pair({target:{origin:'http://127.0.0.1:$PORT'},code:'123456'});return 'paired'})()" | tee -a "$RESULTS"

fail=0
for call in $(seq 1 "$CALLS"); do
  before_played=$(count played)
  before_barge=$(count barge_in)
  before_complete=$(count reply_complete)
  drive "(async()=>{const n=window.__HUNDREDFOLD_NATIVE__;const t={origin:'http://127.0.0.1:$PORT'};window.__ev=[];await n.voiceStart({target:t,sessionId:'call-$call',mode:'hands-free'},(m)=>window.__ev.push(m));return 'started'})()" >/dev/null
  wait_count hello "$call" 10
  sleep "${CALL_SETTLE_S:-4}" # a call's audio sits idle for a while before the user speaks
  node "$here/emulator-audio.mjs" inject "$QUESTION" >/dev/null
  if wait_count reply_complete $((before_complete + 1)) 90; then
    played=$(( $(count played) - before_played ))
    barge=$(( $(count barge_in) - before_barge ))
    say "call $call: reply complete, played reports=$played, barge-ins=$barge"
    [ "$barge" -eq 0 ] && [ "$played" -ge 1 ] || { say "call $call: FAIL (first reply cut or not reported)"; fail=1; }
  else
    say "call $call: FAIL (reply never completed)"; fail=1
  fi
  drive "window.__HUNDREDFOLD_NATIVE__.voiceStop()" >/dev/null || true
  wait_count bye "$call" 15 || true
  sleep 1
done

issues=$(count playback_issue)
say "playback_issue frames received: $issues"
[ "$issues" -eq 0 ] || fail=1
adb logcat -d -s HundredfoldVoice:V AndroidRuntime:E > "$OUT/logcat-voice.txt" || true
say "logcat: playback_* lines: $(grep -c 'event=playback_\(stalled\|restarted\|failed\|recovered\|state_repaired\)' "$OUT/logcat-voice.txt" || true), crashes: $(grep -c 'FATAL EXCEPTION' "$OUT/logcat-voice.txt" || true)"
[ "$fail" -eq 0 ] && say "PASS: $CALLS calls" || say "FAIL"
exit "$fail"
