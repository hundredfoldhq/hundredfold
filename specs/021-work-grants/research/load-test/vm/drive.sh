#!/usr/bin/env bash
# The whole load test: boots the throwaway machine, puts the build in it, runs the load and the mixed
# endings (with a clean reboot and a pulled plug among them), brings the results out and takes it down.
#
#   VM_IMAGE=<cloud image> drive.sh <vm dir> <built checkout> <result dir> [load|endings|starting|all]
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
  for how in reboot reset; do
    step "before the machine restarts ($how)" "endings.mjs before-restart \$HOME/ledger.json" endings
    in_vm cat ledger.json > "$out/ledger.json"
    before=$(boot_id)
    say "$how"
    if [ "$how" = reboot ]; then root 'sudo systemctl reboot' || true; else "$here/vm.sh" reset "$dir"; fi
    booted "$before"
    step "after the machine restarted ($how)" "endings.mjs after-restart \$HOME/ledger.json" endings
  done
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
say "done"
