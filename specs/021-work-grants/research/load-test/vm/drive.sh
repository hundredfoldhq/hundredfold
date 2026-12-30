#!/usr/bin/env bash
# The whole load test: boots the throwaway machine, puts the build in it, runs the load and the mixed
# endings (with a clean reboot and a pulled plug among them), brings the results out and takes it down.
#
#   VM_IMAGE=<cloud image> drive.sh <vm dir> <built checkout> <result dir> [load|endings|starting|resets|all]
#
# KEEP=1 leaves the machine up afterwards, to look around in it.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
dir=$1; checkout=$2; out=$3; what=${4:-all}
mkdir -p "$out"

say() { echo "$(date -u +%H:%M:%S) $*"; }
guest() { "$here/vm.sh" ssh "$dir" agent -o ServerAliveInterval=30 "$@"; }
in_vm() { "$here/vm.sh" ssh "$dir" agent "$@"; }
root() { "$here/vm.sh" ssh "$dir" ops "$@"; }
# Bounded: a connection made while the machine is going down can stay open for good.
boot_id() { timeout 60 "$here/vm.sh" ssh "$dir" agent cat /proc/sys/kernel/random/boot_id 2>/dev/null; }

# Until the machine answers with a boot id other than the one given (none: any).
booted() {
  local before=${1:-} now
  for _ in $(seq 1 80); do
    now=$(boot_id || true)
    if [ -n "$now" ] && [ "$now" != "$before" ]; then return 0; fi
    sleep 10
  done
  say "the machine did not come up"; return 1
}

[ "${KEEP:-}" = 1 ] || trap '"$here/vm.sh" down "$dir"' EXIT
# A machine kept from an earlier run is used as it is.
if [ -f "$dir/pid" ] && kill -0 "$(cat "$dir/pid")" 2>/dev/null; then
  say "already up"
else
  say "booting"
  "$here/vm.sh" up "$dir"
fi
booted
root 'sudo cloud-init status --wait >/dev/null; sudo loginctl enable-linger agent'
in_vm 'uname -r; systemctl --version | head -1; nproc' | tee "$out/machine.txt"
say "provisioning"
"$here/provision.sh" "$dir" "$checkout"

step() { say "$1"; in_vm "cd lt && ./node guest/$2" 2>&1 | tee -a "$out/$3.log"; }

# The plug, pulled the moment the last request is in the record. The ledger comes out with that line and is put back
# once the machine is up: nothing is flushed to the machine's disk that would not have been anyway.
pull_the_plug() {
  local before line read_at pulled= ssh
  before=$(boot_id)
  say "before the machine is reset"
  while IFS= read -r line; do
    if [ "${line#PULL }" = "$line" ]; then echo "$line" | tee -a "$out/endings.log"; continue; fi
    read_at=$(date +%s%3N)
    "$here/vm.sh" reset "$dir"
    # How long the pulling took, by this host's clock: report.mjs adds it to the age the guest gave the request.
    pulled=$(($(date +%s%3N) - read_at))
    say "reset"
    printf '%s\n' "${line#PULL }" | node -e '
      const ledger = JSON.parse(require("fs").readFileSync(0, "utf8"));
      (ledger.pullSeconds ??= []).push(Number(process.argv[1]) / 1000);
      console.log(JSON.stringify(ledger));' "$pulled" > "$out/ledger.json"
    break
  done < <(exec "$here/vm.sh" ssh "$dir" agent "cd lt && ./node guest/endings.mjs before-reset \$HOME/ledger.json" 2>&1)
  ssh=$!
  kill "$ssh" 2>/dev/null || true
  [ -n "$pulled" ] || { say "the plug was never pulled"; return 1; }
  booted "$before"
  in_vm 'cat > ledger.json' < "$out/ledger.json"
  step "after the machine was reset" "endings.mjs after-restart \$HOME/ledger.json" endings
}

if [ "$what" = load ] || [ "$what" = all ]; then
  # What the host gave the machine, beside what the machine believes it used.
  "$here/host-sample.sh" "$(cat "$dir/pid")" > "$out/host.txt" &
  sampler=$!
  status=0
  step "load" "load.mjs \$HOME/load.json" load || status=$?
  kill "$sampler" 2>/dev/null || true
  [ "$status" = 0 ] || exit "$status"
  in_vm cat load.json > "$out/load.json"
fi

if [ "$what" = endings ] || [ "$what" = all ]; then
  # A machine that has had endings before is refused by endings.mjs: its record keeps them for days.
  in_vm 'rm -f ledger.json'
  step "endings" "endings.mjs run \$HOME/ledger.json" endings
  step "before the machine reboots" "endings.mjs before-reboot \$HOME/ledger.json" endings
  before=$(boot_id)
  say "reboot"
  root 'sudo systemctl reboot' || true
  booted "$before"
  step "after the machine rebooted" "endings.mjs after-restart \$HOME/ledger.json" endings
  for _ in 1 2 3; do pull_the_plug; done
  step "verdict" "endings.mjs verdict \$HOME/ledger.json" endings
  in_vm cat ledger.json > "$out/ledger.json"
  step "where a cancel spends its time" "cancel-time.mjs" cancel-time
fi
# Only the stops sent as the work starts, which the endings include.
if [ "$what" = starting ]; then
  in_vm 'rm -f ledger.json'
  step "stopped as it starts" "endings.mjs starting \$HOME/ledger.json" endings
  in_vm cat ledger.json > "$out/ledger.json"
fi
# Only the pulled plugs, RESETS of them (3).
if [ "$what" = resets ]; then
  in_vm 'rm -f ledger.json'
  step "a gateway for the resets" "endings.mjs ready \$HOME/ledger.json" endings
  for _ in $(seq 1 "${RESETS:-3}"); do pull_the_plug; done
  step "verdict" "endings.mjs verdict \$HOME/ledger.json" endings
  in_vm cat ledger.json > "$out/ledger.json"
fi
say "done"
