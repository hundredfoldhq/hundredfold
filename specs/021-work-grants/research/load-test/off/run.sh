#!/usr/bin/env bash
# One probe of one built checkout, cut off from the machine: its own account home and /run (so no
# systemd user manager, no Docker and no real grants state), loopback only, and every process gone
# when it ends.
#
#   run.sh <built checkout> <absent|off|on> <result.json>
#
# The checkout is mounted at the same path every time, so two checkouts give comparable arguments.
# Needs bwrap, strace and Node 24 (the one first on PATH).
set -euo pipefail

[[ $# -eq 3 ]] || { echo "usage: run.sh <built checkout> <absent|off|on> <result.json>" >&2; exit 2; }
checkout="$(cd "$1" && pwd -P)"
mode="$2"
out="$(realpath -m "$3")"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
node="$(readlink -f "$(command -v node)")"
node_root="$(dirname "$(dirname "$node")")"

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/off/repo" "$scratch/off/scripts"
cp "$here/fake-engine.mjs" "$here/probe.mjs" "$scratch/off/scripts/"
printf 'root:x:0:0:root:/root:/bin/sh\noffprobe:x:%s:%s::/tmp/off/account:/bin/bash\n' "$(id -u)" "$(id -g)" > "$scratch/passwd"

# /tmp is replaced first: the checkout, node or this script may not live under it.
bwrap --ro-bind / / --dev /dev --proc /proc \
  --tmpfs /tmp --tmpfs /run --tmpfs /home --ro-bind "$node_root" "$node_root" \
  --bind "$scratch/off" /tmp/off --ro-bind "$checkout" /tmp/off/repo --ro-bind "$scratch/passwd" /etc/passwd \
  --unshare-net --unshare-pid --die-with-parent --clearenv \
  --setenv PATH "$(dirname "$node"):/usr/bin:/bin" --setenv HOME /tmp/off/host \
  --chdir /tmp/off -- "$node" /tmp/off/scripts/probe.mjs "$mode"

cp "$scratch/off/out.json" "$out"
cp "$scratch/off/gateway.log" "${out%.json}.gateway.log"
