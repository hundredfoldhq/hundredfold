#!/usr/bin/env bash
# Every five seconds: the CPUs the host gave the virtual machine since the last line, and the host's load.
# A guest under emulation cannot see the time it was kept waiting, so this is read from outside.
#
#   host-sample.sh <qemu pid>
set -euo pipefail
ticks() {
  local total=0 line
  for stat in /proc/"$1"/task/*/stat; do
    line=$(cat "$stat" 2>/dev/null) || continue
    # After the name in brackets: user and system time are the 12th and 13th fields.
    read -r -a fields <<<"${line##*) }"
    total=$((total + fields[11] + fields[12]))
  done
  echo "$total"
}
hz=$(getconf CLK_TCK)
before=$(ticks "$1"); at=$(date +%s%N)
while [ -d /proc/"$1" ]; do
  sleep 5
  now=$(ticks "$1"); then_=$(date +%s%N)
  read -r load _ < /proc/loadavg
  awk -v d=$((now - before)) -v hz="$hz" -v ns=$((then_ - at)) -v t="$(date -u +%T)" -v l="$load" 'BEGIN { printf "%s cpus=%.2f hostload=%s\n", t, d / hz / (ns / 1e9), l }'
  before=$now; at=$then_
done
