#!/usr/bin/env bash
# Network-loss run on the Docker emulator: voice mode is started in the installed shell app against the
# fake gateway, then the network is taken away and given back in several ways while the native voice log,
# the phone's speaker and the fake gateway's log are captured:
#
#   1. airplane mode on and off      -> lost, an immediate reconnect, reconnected
#   2. a dead route (adb reverse removed) with the network gone, then both restored
#                                    -> lost, failing attempts, the network back skips the wait, reconnected
#   3. a connection that dies silently (fake gateway blackhole) and a network change
#                                    -> a ping nothing answers, lost, reconnected
#   4. the user speaking when the network goes -> native_state carries unsent: true
#   5. a route that never comes back (GIVE_UP=1; takes about two minutes)
#                                    -> gave up, and the platform stopped after the chime
#
#   EVIDENCE_DIR=/path APK=/path/app-universal-debug.apk [GIVE_UP=1] ./run-network-reconnect-test.sh
#
# The emulator container must already be running (see packages/shell/README.md) and `npm install` must have
# been run in this directory. Exit status is non-zero when an expected event never shows in the voice log.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
NAME=${EMULATOR_CONTAINER:-hf-emu}
OUT=${EVIDENCE_DIR:?set EVIDENCE_DIR}
APK=${APK:?set APK to the debug APK}
PORT=${FAKE_PORT:-7792}
GIVE_UP=${GIVE_UP:-0}
mkdir -p "$OUT"
SERVER_LOG="$OUT/server.jsonl"
TIMELINE="$OUT/timeline.log"
VOICE_LOG="$OUT/voice-log.txt"
: > "$TIMELINE"
: > "$VOICE_LOG"

adb() { docker exec "$NAME" adb "$@"; }
now_ms() { date +%s%3N; }
T0=$(now_ms)
say() { printf '%7.1fs  %s\n' "$(echo "($(now_ms) - $T0) / 1000" | bc -l)" "$*" | tee -a "$TIMELINE"; }
drive() { ADB="docker exec $NAME adb" node "$here/drive-shell.mjs" "$1"; }
# Number of lines in the voice log that match a pattern.
vcount() { { grep -c -E "$1" "$VOICE_LOG" || true; } | head -1; }
# wait_voice <pattern> <count it must reach> <timeout s>. A timeout is recorded as a failure and the run goes on.
wait_voice() {
  local deadline=$(( $(date +%s) + $3 ))
  while [ "$(vcount "$1")" -lt "$2" ]; do
    [ "$(date +%s)" -lt "$deadline" ] || { say "FAIL: timed out waiting for '$1' >= $2 (have $(vcount "$1"))"; FAILED=1; return 0; }
    sleep 0.3
  done
  say "saw '$1' ($(vcount "$1"))"
}
# next <pattern>: the count that means "one more than now" (take it before the action that causes the event).
next() { echo $(( $(vcount "$1") + 1 )); }
FAILED=0
RECS=()
INJECT_PID=

cleanup() {
  [ -z "${SERVER_PID:-}" ] || kill "$SERVER_PID" 2>/dev/null || true
  # The logcat runs inside the container: its own pid (written by the wrapper below) is what to kill, not the
  # host-side pipe that reads it.
  docker exec "$NAME" sh -c 'kill "$(cat /tmp/net-logcat.pid 2>/dev/null)" 2>/dev/null; rm -f /tmp/net-logcat.pid' >/dev/null 2>&1 || true
  [ -z "${LOGCAT_PID:-}" ] || kill "$LOGCAT_PID" 2>/dev/null || true
  for pid in "${RECS[@]:-}" "${INJECT_PID:-}"; do [ -z "$pid" ] || kill "$pid" 2>/dev/null || true; done
  adb shell pkill -INT screenrecord >/dev/null 2>&1 || true
  adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null 2>&1 || true
  adb shell cmd connectivity airplane-mode disable >/dev/null 2>&1 || true
  adb shell svc wifi enable >/dev/null 2>&1 || true
}
trap cleanup EXIT

export EMULATOR_GRPC_TOKEN
EMULATOR_GRPC_TOKEN=$(docker exec "$NAME" bash -c 'grep -h grpc.token /tmp/emulator-runtime/avd/running/pid_*.ini' | head -1 | cut -d= -f2-)

say "installing the app"
docker cp "$APK" "$NAME:/tmp/app.apk"
adb install -r -g /tmp/app.apk >/dev/null
adb shell am force-stop run.hundredfold.shell
adb shell settings put system screen_off_timeout 600000
adb shell input keyevent 224

say "starting the fake gateway on :$PORT (with ping)"
node "$here/fake-voice-server.mjs" --port "$PORT" --log "$SERVER_LOG" --ping --think-ms 3000 >"$OUT/server.err" 2>&1 &
SERVER_PID=$!
sleep 1
adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
adb logcat -c
# The native voice log: Kotlin lines (HundredfoldVoice) and the Rust core's (hf_voice, via RustStdoutStderr).
docker exec "$NAME" sh -c 'echo $$ > /tmp/net-logcat.pid; exec adb logcat -v epoch -s HundredfoldVoice RustStdoutStderr:V' | grep --line-buffered -E "event=" > "$VOICE_LOG" &
LOGCAT_PID=$!

# The phone's speaker, one short recording per step (the emulator's audio stream ends when nothing plays for a
# while), each file with its start time beside it so a chime can be lined up with the voice log.
rec() {
  node "$here/emulator-audio.mjs" record "$OUT/speaker-$1.wav" --seconds "$2" >/dev/null 2>&1 &
  RECS+=($!)
  sleep 1
}
rec start 25
docker exec -d "$NAME" adb shell screenrecord --time-limit 180 --bit-rate 2000000 /sdcard/net.mp4

say "launching the app, pairing, starting voice mode"
adb shell am start -n run.hundredfold.shell/.MainActivity >/dev/null
for _ in $(seq 1 30); do drive 'document.readyState' >/dev/null 2>&1 && break; sleep 1; done
drive "(async()=>{const n=window.__HUNDREDFOLD_NATIVE__;const t={origin:'http://127.0.0.1:$PORT'};await n.pair({target:t,code:'123456'});window.__ev=[];await n.voiceStart({target:t,sessionId:'demo-session',mode:'hands-free'},(m)=>window.__ev.push(m));await new Promise(r=>setTimeout(r,1500));return n.voiceStatus()})()" | tee -a "$TIMELINE"
wait_voice 'event=ready ' 1 15
sleep 3 # the start beeps are over

native_events() { drive "JSON.stringify(window.__ev.filter(e=>e&&e.type==='native_state'))"; }

LOST='event=connection_lost '
BACK='event=reconnected '
say "== 1. airplane mode on, then off"
rec lost-then-back 14
L=$(next "$LOST"); R=$(next "$BACK")
adb shell cmd connectivity airplane-mode enable
wait_voice 'event=connection_lost .*cause=network_lost' "$L" 15
sleep 4
adb shell cmd connectivity airplane-mode disable
wait_voice "$BACK" "$R" 30
sleep 3

say "== 2. dead route and no network, then both restored"
rec outage 16
L=$(next "$LOST"); R=$(next "$BACK"); F=$(( $(vcount 'event=reconnect_attempt_failed') + 2 ))
adb reverse --remove "tcp:$PORT"
adb shell cmd connectivity airplane-mode enable
wait_voice 'event=connection_lost .*cause=network_lost' "$L" 15
wait_voice 'event=reconnect_attempt_failed' "$F" 40
adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
adb shell cmd connectivity airplane-mode disable
wait_voice "$BACK" "$R" 40
sleep 3

say "== 3. a connection that died silently, then a network change (ping)"
rec ping 25
# The network goes (wifi off) and the client reconnects at once; the new connection is then killed silently
# (the fake gateway stops answering on it) and the network coming back (wifi on) makes the client ping it.
L=$(next "$LOST"); R=$(next "$BACK")
adb shell svc wifi disable
wait_voice 'event=connection_lost .*cause=network_lost' "$L" 15
wait_voice "$BACK" "$R" 30
sleep 2
curl -s "localhost:$PORT/blackhole?on=1" >/dev/null
sleep 1
L=$(next 'event=connection_lost .*cause=ping'); R=$(next "$BACK"); P=$(next 'client_frame .*"type":"ping"'); T=$(next 'event=ping_timeout')
adb shell svc wifi enable
wait_voice 'client_frame .*"type":"ping"' "$P" 20
wait_voice 'event=ping_timeout' "$T" 15
wait_voice 'event=connection_lost .*cause=ping' "$L" 5
wait_voice "$BACK" "$R" 40
curl -s "localhost:$PORT/blackhole?on=0" >/dev/null
sleep 4

say "== 4. the user is speaking when the network goes"
rec unsent 25
python3 - "$OUT/speech.wav" <<'PY'
import math, struct, sys, wave
rate = 16000
w = wave.open(sys.argv[1], "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
frames = b"".join(struct.pack("<h", int(9000 * math.sin(2 * math.pi * 220 * i / rate) * (0.6 + 0.4 * math.sin(2 * math.pi * 3 * i / rate)))) for i in range(rate * 8))
w.writeframes(frames); w.close()
PY
node "$here/emulator-audio.mjs" inject "$OUT/speech.wav" >/dev/null 2>&1 &
INJECT_PID=$!
sleep 3
L=$(next 'event=connection_lost .*cause=network_lost.*unsent=true'); R=$(next "$BACK")
adb shell cmd connectivity airplane-mode enable
wait_voice 'event=connection_lost .*cause=network_lost.*unsent=true' "$L" 15
adb shell cmd connectivity airplane-mode disable
wait_voice "$BACK" "$R" 40
kill "$INJECT_PID" 2>/dev/null || true
say "native_state events seen by the web: $(native_events)"
native_events | grep -q 'unsent' || { say "FAIL: no native_state carried unsent"; FAILED=1; }
sleep 3

if [ "$GIVE_UP" = 1 ]; then
  say "== 5. a route that never comes back (give-up after two minutes)"
  adb reverse --remove "tcp:$PORT"
  adb shell cmd connectivity airplane-mode enable
  sleep 105
  rec gave-up 30
  wait_voice 'event=reconnect_gave_up' 1 170
  wait_voice 'event=platform_stop_after' 1 5
  wait_voice 'event=run_session_end' 1 10
  sleep 2
  say "voice status after give-up: $(drive 'window.__HUNDREDFOLD_NATIVE__.voiceStatus()')"
  say "native_state events seen by the web: $(native_events)"
fi

say "collecting the recordings"
sleep 2
for pid in "${RECS[@]}"; do kill "$pid" 2>/dev/null || true; done
adb shell pkill -INT screenrecord >/dev/null 2>&1 || true
sleep 3
docker exec "$NAME" adb pull /sdcard/net.mp4 /tmp/net.mp4 >/dev/null 2>&1 && docker cp "$NAME:/tmp/net.mp4" "$OUT/screen.mp4" || true
say "fake gateway events: opened $(grep -c '"event":"socket_open"' "$SERVER_LOG") sockets, resume frames $(grep -c '"event":"resume"' "$SERVER_LOG"), pings $(grep -c '"event":"ping"' "$SERVER_LOG")"
[ "$FAILED" = 0 ] && say "PASS" || { say "FAILED"; exit 1; }
