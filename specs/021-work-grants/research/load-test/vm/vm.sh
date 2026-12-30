#!/bin/sh
# The throwaway machine the load test runs in: software emulation, no root on the host.
#
#   vm.sh up|down|reset <dir> ; vm.sh ssh <dir> <user> [command] ; vm.sh push <dir> <user> <file...>
#
# <dir> holds everything: the disk, the key and the console log. PORT (default 22967) and VM_IMAGE
# (an Ubuntu server cloud image) come from the environment. One machine at a time on a shared host.
set -eu
cmd=$1; dir=$2; port=${PORT:-22967}; here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$dir"
opts="-i $dir/id -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=20"
case $cmd in
up)
  [ -f "$dir/id" ] || ssh-keygen -q -t ed25519 -N '' -f "$dir/id"
  sed "s|SSH_KEY|$(cat "$dir/id.pub")|" "$here/user-data" > "$dir/user-data"
  printf 'instance-id: load-test\nlocal-hostname: load-test\n' > "$dir/meta-data"
  genisoimage -quiet -output "$dir/seed.iso" -volid cidata -joliet -rock "$dir/user-data" "$dir/meta-data"
  [ -f "$dir/disk.qcow2" ] || qemu-img create -q -f qcow2 -F qcow2 -b "${VM_IMAGE:?an Ubuntu cloud image}" "$dir/disk.qcow2" 20G
  nice -n 10 qemu-system-x86_64 -name load-test -accel tcg,thread=multi,tb-size=1024 -cpu max -smp 4 -m 6G -display none \
    -drive file="$dir/disk.qcow2",if=virtio -drive file="$dir/seed.iso",if=virtio,format=raw,readonly=on \
    -netdev user,id=n0,hostfwd=tcp:127.0.0.1:"$port"-:22 -device virtio-net-pci,netdev=n0 \
    -serial file:"$dir/console.log" -monitor unix:"$dir/monitor.sock",server,nowait -pidfile "$dir/pid" -daemonize ;;
down)
  if [ -f "$dir/pid" ]; then kill "$(cat "$dir/pid")" 2>/dev/null || true; rm -f "$dir/pid"; fi ;;
reset)
  # The power button held in: nothing inside gets to tidy up.
  python3 -I -c 'import socket,sys,time; s=socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); s.sendall(b"system_reset\n"); time.sleep(1)' "$dir/monitor.sock" ;;
ssh)
  user=$3; shift 3
  exec ssh $opts -p "$port" "$user@127.0.0.1" "$@" ;;
push)
  user=$3; shift 3
  exec scp -q $opts -P "$port" "$@" "$user@127.0.0.1:" ;;
*) echo "usage: vm.sh up|down|reset|ssh|push <dir> ..." >&2; exit 2 ;;
esac
