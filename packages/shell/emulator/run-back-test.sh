#!/usr/bin/env bash
# BACK-button run on the Docker emulator. Pins these behaviours of the main activity:
#   1. BACK at the app root moves the task to the background and does NOT end the
#      process (finishing the activity used to abort it); reopening resumes the same
#      page with no reload.
#   2. BACK on a page with in-app history steps back inside the app.
#   3. With voice mode running, BACK leaves the voice foreground service and the
#      gateway socket alive.
#   4. Against a page with a fake `__HUNDREDFOLD_BACK__`, on Android 14 or later with
#      gesture navigation: an edge swipe reaches it as start, progress and then cancel
#      or commit, from either edge; what it does not take goes on as before; a second
#      Back before it answers does nothing; a blocked page does not hold Back and is
#      never sent the commit; a slow commit is not doubled; history that begins during
#      a gesture leaves the next Back with the page; a selection's toolbar closes first.
#      Then what a press of the navigation bar's button delivers with three-button
#      navigation.
# Exits non-zero on the first failed check. Evidence lands in $EVIDENCE_DIR.
#
#   EVIDENCE_DIR=/path APK=/path/app-universal-debug.apk ./run-back-test.sh
#
# The emulator container must already be running (see packages/shell/README.md) and
# `npm install` must have been run in this directory. Set SKIP_VOICE=1 to leave the
# voice check out. The navigation mode is put back afterwards.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
NAME=${EMULATOR_CONTAINER:-hf-emu}
OUT=${EVIDENCE_DIR:?set EVIDENCE_DIR}
APK=${APK:?set APK to the debug APK}
PORT=${FAKE_PORT:-7790}
APP=run.hundredfold.shell
mkdir -p "$OUT"
LOG="$OUT/back-test.log"
: > "$LOG"

adb() { docker exec "$NAME" adb "$@"; }
say() { printf '%s\n' "$*" | tee -a "$LOG"; }
drive() { ADB="docker exec $NAME adb" node "$here/drive-shell.mjs" "$1"; }
pid() { adb shell pidof "$APP" | tr -d '\r' | awk '{print $1}' || true; }
fail() { say "FAIL: $*"; exit 1; }
top_activity() { adb shell dumpsys activity activities | grep topResumedActivity | head -1 | tr -d '\r' || true; }
in_foreground() { [[ "$(top_activity)" == *"$APP"* ]]; }
wait_page() { for _ in $(seq 1 40); do drive 'document.readyState' >/dev/null 2>&1 && return 0; sleep 1; done; fail "the page never loaded"; }
launch() { adb shell am start -n "$APP/.MainActivity" >/dev/null; }
# grep reads the whole log: with -q it stops at the first match, adb dies of the broken pipe, and under
# pipefail that reads as "no abort".
no_abort() { ! adb logcat -d | grep -E 'FORTIFY|Fatal signal' >/dev/null; }
nav_mode() { adb shell settings get secure navigation_mode | tr -d '\r'; }
# 0 is three buttons, 1 two buttons, 2 gestures.
set_nav() {
  local overlay=threebutton
  [ "$1" != 1 ] || overlay=twobutton
  [ "$1" != 2 ] || overlay=gestural
  adb shell cmd overlay enable-exclusive --category "com.android.internal.systemui.navbar.$overlay"
  for _ in $(seq 1 30); do
    # The setting changes before the system UI has put up (or taken down) its edge gesture.
    if [ "$(nav_mode)" = "$1" ] && { [ "$1" != 2 ] || adb shell dumpsys window | grep EdgeBackGestureHandler >/dev/null; }; then
      sleep 5; return 0
    fi
    sleep 1
  done
  fail "the navigation mode did not change to $1"
}
cleanup() {
  [ -z "${SERVER_PID:-}" ] || kill "$SERVER_PID" 2>/dev/null || true
  [ -z "${NAV_BEFORE:-}" ] || set_nav "$NAV_BEFORE" || true
}
trap cleanup EXIT

# A page's side of Back that records what it is told. `__take` is what commit answers, `__busy`
# how long it blocks first and `__stall` how long start blocks. With `__acts`, a commit it takes
# steps the history back, as the real page does.
fake_page() {
  drive '(()=>{window.__ev=[];window.__take=true;window.__busy=0;window.__stall=0;window.__acts=false;
    const note=(...e)=>window.__ev.push([Math.round(performance.now()),...e]);
    const block=(ms)=>{const end=Date.now()+ms;while(Date.now()<end){}};
    window.__HUNDREDFOLD_BACK__={
      start(edge){note("start",edge);block(window.__stall);return true},
      progress(f,x){note("progress",Math.round(f*1000)/1000,Math.round(x*10)/10)},
      cancel(){note("cancel")},
      commit(){block(window.__busy);note("commit");if(window.__take&&window.__acts)history.back();return window.__take}};
    return true})()' >/dev/null
}
clear_events() { drive 'window.__ev=[];true' >/dev/null; adb logcat -c; }
kinds() { drive 'window.__ev.map((e)=>e[1]).join(",")' | tr -d '"'; }
# Writes down the frames the page got and what the activity logged, then checks their order.
expect() {
  local got; got=$(kinds)
  say "page got: $(drive 'JSON.stringify(window.__ev)')"
  adb logcat -d -s HundredfoldBack:V | grep -v '^---' | tr -d '\r' | tee -a "$LOG" || true
  [[ "$got" =~ ^$1$ ]] || fail "$2: the page got '$got'"
}
still_there() {
  [ "$(pid)" = "$P0" ] || fail "$1 ended the process"
  no_abort || fail "$1: logcat shows an abort"
}
# A finger down at the first x, moved through the rest and lifted at the last; "-" holds it still. Moving back
# toward the edge after a hold lets the gesture go: a quick flick commits however short it is.
swipe() {
  local y=1200 cmd at x
  cmd="input motionevent DOWN $1 $y"; at=$1; shift
  for x in "$@"; do
    if [ "$x" = - ]; then cmd+="; sleep 1"; else cmd+="; input motionevent MOVE $x $y"; at=$x; fi
  done
  adb shell "$cmd; input motionevent UP $at $y"
}
two_steps() { drive 'history.pushState({step:1},"","/#/step-one"); history.pushState({step:2},"","/#/step-two"); true' >/dev/null; }
hash_is() { [ "$(drive 'location.hash')" = "\"$1\"" ] || fail "$2: the page is at $(drive 'location.hash'), not '$1'"; }
three_steps() { drive 'for(const n of ["one","two","three"])history.pushState({},"","/#/"+n);true' >/dev/null; }
never_fell_back() {
  ! adb logcat -d -s HundredfoldBack:V | grep 'fell back' >/dev/null || fail "$1: the activity did Back as well"
}
# Holds a finger on the middle of a block of text put over the page, which selects a word and opens its toolbar.
select_text() {
  drive '(()=>{let p=document.getElementById("pick");if(!p){p=document.createElement("p");p.id="pick";
    p.textContent="words words words words";document.body.appendChild(p)}
    p.style.cssText="position:fixed;left:0;right:0;top:10%;height:15%;margin:0;font-size:48px;z-index:99999;background:#fff;color:#000;user-select:text;-webkit-user-select:text";
    return true})()' >/dev/null
  adb shell input swipe 200 425 200 425 1500; sleep 3
  [ "$(drive 'getSelection().toString()')" != '""' ] || fail "the long press selected nothing"
}
selection_closed() {
  [ "$(drive 'getSelection().toString()')" = '""' ] || fail "$1: the text is still selected"
  expect '' "$1: the page heard of it"
  hash_is "#/three" "$1"; in_foreground || fail "$1 left the app"
}
# How often the activity did Back itself, and that the one time was what was expected.
fell_back_once() {
  local got
  got=$(adb logcat -d -s HundredfoldBack:V | grep -o 'fell back: .*' | tr -d '\r' || true)
  [ "$got" = "fell back: $1" ] || fail "$2: the activity did '$got', not one 'fell back: $1'"
}

gesture_checks() {
  local sdk width right
  sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
  say "== the emulator runs Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $sdk)"
  [ "$sdk" -ge 34 ] || { say "the gesture checks need API 34 or later: skipped"; return 0; }
  NAV_BEFORE=$(nav_mode)
  set_nav 2
  width=$(adb shell wm size | tail -1 | tr -d '\r' | sed 's/.* //; s/x.*//')
  right=$((width - 1))
  adb shell setprop log.tag.HundredfoldBack DEBUG
  adb shell am force-stop "$APP"
  launch; wait_page; sleep 8
  fake_page; P0=$(pid); two_steps # with history, where Tauri's own Back callback would take the gesture

  say "== 4. an edge swipe let go early: start, progress, cancel"
  clear_events; swipe 1 100 200 - 150 80 40 10 -; sleep 2
  expect 'start(,progress)+,cancel' "left edge, let go early"
  hash_is "#/step-two" "a cancelled swipe"; in_foreground || fail "a cancelled swipe left the app"
  clear_events; swipe $right $((right - 100)) $((right - 200)) - $((right - 150)) $((right - 80)) $((right - 40)) $((right - 10)) -; sleep 2
  expect 'start(,progress)+,cancel' "right edge, let go early"
  hash_is "#/step-two" "a cancelled swipe"

  say "== 5. a full edge swipe the page takes: start, progress, commit, and no step of the activity's"
  clear_events; swipe 1 100 200 350 500 650; sleep 2
  expect 'start(,progress)+,commit' "left edge, full"
  hash_is "#/step-two" "a Back the page took"
  clear_events; swipe $right $((right - 100)) $((right - 200)) $((right - 350)) $((right - 500)) $((right - 650)); sleep 2
  expect 'start(,progress)+,commit' "right edge, full"
  hash_is "#/step-two" "a Back the page took"
  still_there "a Back the page took"

  say "== 6. a Back the page does not take: history, then the background"
  drive 'window.__take=false;true' >/dev/null
  clear_events; swipe 1 100 200 350 500 650; sleep 2
  expect 'start(,progress)+,commit' "refused, with history"
  hash_is "#/step-one" "a refused Back"; in_foreground || fail "a refused Back with history left the app"
  adb shell input keyevent 4; sleep 2; hash_is "" "a refused Back"
  clear_events; swipe 1 100 200 350 500 650; sleep 3
  in_foreground && fail "a refused Back at the root left the app in the foreground"
  still_there "a refused Back at the root"
  launch; sleep 2
  expect 'start(,progress)+,commit' "refused, at the root"

  say "== 7. a second Back before the page has answered does nothing"
  two_steps; drive 'window.__take=false;window.__busy=500;true' >/dev/null
  clear_events; adb shell input keyevent 4 4; sleep 3
  expect 'start,commit' "two presses at once" # a key press reports a start too, and no progress
  hash_is "#/step-one" "two presses at once"; in_foreground || fail "two presses left the app"
  drive 'window.__busy=0;true' >/dev/null

  # The page is blocked for 2s from the moment the Back reaches it, twice what the activity waits. Its
  # commit would step the history, so sending it all the same would show as a second step.
  say "== 8. a page blocked for 2s: Back happens once, and its commit is not sent"
  three_steps
  drive 'window.__take=true;window.__acts=true;window.__stall=2000;true' >/dev/null
  clear_events; adb shell input keyevent 4; sleep 6
  expect 'start,cancel' "a blocked page"
  fell_back_once PAGE_BACK "a blocked page"
  hash_is "#/two" "a blocked page (one step back from #/three)"
  say "blocked page with history: exactly one entry back, #/three to #/two"

  say "== 8b. the same at the bottom screen: to the background once, and the process lives"
  adb shell am force-stop "$APP"; launch; wait_page; sleep 8
  fake_page; P0=$(pid)
  drive 'window.__take=false;window.__stall=2000;true' >/dev/null
  clear_events; adb shell input keyevent 4; sleep 6
  in_foreground && fail "a blocked page held Back at the bottom screen"
  fell_back_once MOVE_TO_BACKGROUND "a blocked page at the bottom screen"
  launch; sleep 5
  in_foreground || fail "the app left the foreground again after it was reopened"
  expect 'start,cancel' "a blocked page at the bottom screen"
  fell_back_once MOVE_TO_BACKGROUND "a blocked page at the bottom screen, once awake"
  still_there "Back on a blocked page"
  drive 'window.__stall=0;true' >/dev/null

  say "== 8c. a commit that takes 1.5s, longer than the activity waits: still one step"
  three_steps
  drive 'window.__busy=1500;window.__take=true;window.__acts=true;true' >/dev/null
  clear_events; adb shell input keyevent 4; sleep 6
  expect 'start,commit' "a slow commit"
  never_fell_back "a slow commit"
  hash_is "#/two" "a slow commit (one step back from #/three)"
  drive 'window.__busy=0;window.__acts=false;true' >/dev/null

  say "== 8d. history that begins during a gesture leaves the next Back with the page"
  adb shell am force-stop "$APP"; launch; wait_page; sleep 8
  fake_page; P0=$(pid)
  clear_events
  swipe 1 100 200 - - - - - - - - 150 80 40 10 - &
  local held=$!
  for _ in $(seq 1 30); do [[ "$(kinds)" != start* ]] || break; sleep 0.2; done
  three_steps
  ! adb logcat -d -s HundredfoldBack:V | grep cancelled >/dev/null || fail "the gesture ended before the history began"
  wait "$held"; sleep 2
  expect 'start(,progress)+,cancel' "the gesture during which history began"
  clear_events; adb shell input keyevent 4; sleep 3
  expect 'start,commit' "the Back after it"
  hash_is "#/three" "the Back after it (the page took it)"

  say "== 8e. Back closes the toolbar over selected text first, and the page hears nothing"
  select_text; clear_events; swipe 1 100 200 350 500 650; sleep 3
  selection_closed "a swipe with text selected"
  select_text; clear_events; adb shell input keyevent 4; sleep 3
  selection_closed "a key press with text selected"
  drive 'document.getElementById("pick").remove();true' >/dev/null
  clear_events; adb shell input keyevent 4; sleep 3
  expect 'start,commit' "the Back after the selection closed"

  say "== 9. what a press of the Back button delivers with three-button navigation"
  set_nav 0; sleep 3
  launch; wait_page; sleep 8
  fake_page # the change of mode recreates the activity, and its page with it
  # The system's bars are not in a uiautomator dump, so the button is found by its place: a fifth of the way
  # across, in the middle of the 48dp navigation bar. The screenshot shows it.
  local height density
  height=$(adb shell wm size | tail -1 | tr -d '\r' | sed 's/.*x//')
  density=$(adb shell wm density | tail -1 | tr -d '\r' | sed 's/.* //')
  adb exec-out screencap -p >"$OUT/three-button.png"
  clear_events; adb shell input tap $((width * 21 / 100)) $((height - density * 24 / 160)); sleep 2
  expect '(start,)?commit' "the Back button"
  say "the Back button delivered: $(kinds)"
  in_foreground || fail "a Back the page took left the app"
  still_there "the Back button"
  set_nav "$NAV_BEFORE"
  adb shell am force-stop "$APP" # the checks after this want a page without the fake
}

say "== installing the app"
docker cp "$APK" "$NAME:/tmp/app.apk"
adb install -r -g /tmp/app.apk >/dev/null
adb shell am force-stop "$APP"
adb shell input keyevent 224 # wake
adb logcat -c

say "== 1. BACK at the root: the process must survive and resume the same page"
launch; wait_page
sleep 8 # a cold start draws slowly without a GPU; a key sent into that first frame on a busy host is an ANR
drive 'window.__marker = "same-page"; true' >/dev/null
P0=$(pid)
say "pid before BACK: $P0"
adb shell input keyevent 4
sleep 6
P1=$(pid)
say "pid after BACK:  ${P1:-<none>}"
[ -n "$P1" ] && [ "$P1" = "$P0" ] || fail "BACK at the root ended the process"
no_abort || fail "logcat shows an abort after BACK"
in_foreground && fail "the app is still in the foreground after BACK"
say "task moved to the background: yes"
launch; sleep 2
[ "$(pid)" = "$P0" ] || fail "reopening started a new process"
say "marker after reopening: $(drive 'window.__marker')"
[ "$(drive 'window.__marker')" = '"same-page"' ] || fail "reopening reloaded the page"

say "== 2. BACK with in-app history: steps back inside the app"
drive 'history.pushState({step:1},"","/#/step-one"); history.pushState({step:2},"","/#/step-two"); true' >/dev/null
say "location before BACK: $(drive 'location.hash')"
adb shell input keyevent 4; sleep 1
say "location after BACK 1: $(drive 'location.hash')"
[ "$(drive 'location.hash')" = '"#/step-one"' ] || fail "BACK did not step back inside the page"
in_foreground || fail "the app left the foreground while the page still had history"
adb shell input keyevent 4; sleep 1
say "location after BACK 2: $(drive 'location.hash')"
[ "$(drive 'location.hash')" = '""' ] || fail "second BACK did not return to the root route"
in_foreground || fail "the app left the foreground before the root"
adb shell input keyevent 4; sleep 3
[ "$(pid)" = "$P0" ] || fail "BACK at the root after in-app back ended the process"
no_abort || fail "logcat shows an abort"
say "root BACK after in-app BACKs: pid still $(pid), app in background"

gesture_checks

[ "${SKIP_VOICE:-}" != 1 ] || { say "PASS (voice step skipped)"; exit 0; }

say "== 3. BACK while voice mode runs: the foreground service and the socket stay up"
SERVER_LOG="$OUT/server.jsonl"; : > "$SERVER_LOG"
node "$here/fake-voice-server.mjs" --port "$PORT" --log "$SERVER_LOG" >"$OUT/server.err" 2>&1 &
SERVER_PID=$!
sleep 1; kill -0 "$SERVER_PID" 2>/dev/null || { cat "$OUT/server.err"; exit 1; }
adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
launch; wait_page; sleep 2
drive "(async()=>{const n=window.__HUNDREDFOLD_NATIVE__;const t={origin:'http://127.0.0.1:$PORT'};await n.pair({target:t,code:'123456'});window.__ev=[];await n.voiceStart({target:t,sessionId:'demo-session',mode:'hands-free'},(m)=>window.__ev.push(m));await new Promise(r=>setTimeout(r,1500));return n.voiceStatus()})()" | tee -a "$LOG"
frames() { curl -s "localhost:$PORT/stats" | python3 -c 'import json,sys; print(json.load(sys.stdin)["upFrames"])'; }
svc() { adb shell dumpsys activity services "$APP" | grep -c 'VoiceService' || true; }
PV0=$(pid); F0=$(frames)
say "voice service records before BACK: $(svc), pid $PV0"
[ "$(svc)" -gt 0 ] || fail "voice service not running before BACK"
adb shell input keyevent 4; sleep 3
F1=$(frames)
say "after BACK: pid $(pid), voice service records $(svc), +$((F1 - F0)) up frames in 3s, socket closes: $(grep -c socket_close "$SERVER_LOG" || true)"
[ "$(pid)" = "$PV0" ] && [ "$(svc)" -gt 0 ] && [ "$((F1 - F0))" -gt 100 ] && [ "$(grep -c socket_close "$SERVER_LOG" || true)" -eq 0 ] \
  || fail "BACK ended the voice session"
adb shell am force-stop "$APP"
say "PASS"
