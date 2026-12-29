sudo CEILING_CPUS=2 sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)
dropin=/etc/systemd/system/docker.service.d/hundredfold-ceiling.conf

# Stop unless this is the kind of install that was tested.
case $CEILING_CPUS in ''|0*|*[!0-9]*) echo "CEILING_CPUS must be a whole number of CPUs"; exit 1;; esac
[ "$CEILING_CPUS" -lt "$(nproc --all)" ] ||
  { echo "CEILING_CPUS must be below the $(nproc --all) CPUs of this machine; nothing was changed"; exit 1; }
docker version >/dev/null 2>&1 ||
  { echo "Docker is not answering; nothing was changed. After a failed run, use the undo commands first."; exit 1; }
[ "$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')" = "systemd 2" ] ||
  { echo "Docker does not use the systemd cgroup driver on cgroup v2; nothing was changed"; exit 1; }
cg=$(systemctl show docker.service -p ControlGroup --value)
case $cg in
  /system.slice/docker.service|/$slice/docker.service) ;;
  *) echo "docker.service runs in '$cg', not where this step expects it; nothing was changed"; exit 1;;
esac
# dockerd must be reading the file this edits, and not be given the parent some other way.
pid=$(systemctl show docker.service -p MainPID --value)
args="$(systemctl show docker.service -p ExecStart --value) $(tr '\0' ' ' < /proc/$pid/cmdline)"
case $args in *--cgroup-parent*) echo "dockerd is started with --cgroup-parent already; nothing was changed"; exit 1;; esac
for f in $(printf '%s\n' "$args" | grep -oE -e '--config-file[= ]+[^ ;]+' | sed -E 's/^--config-file[= ]+//'); do
  [ "$(realpath -m "$f")" = "$json" ] ||
    { echo "dockerd reads its settings from $f, not $json; nothing was changed"; exit 1; }
done
# The result is confirmed with a small container, so have its image before changing anything.
docker image inspect alpine >/dev/null 2>&1 || docker pull -q alpine >/dev/null ||
  { echo "cannot get the alpine image used to confirm the result; nothing was changed"; exit 1; }

# Write the new daemon.json beside the old one, keeping every other key, and have Docker check it.
mkdir -p "$(dirname "$json")"
python3 -I - "$json" "$slice" <<'PY'
import json, os, shutil, sys
path, name = sys.argv[1], sys.argv[2]
exists = os.path.exists(path)
text = open(path).read() if exists else ""
conf = json.loads(text) if text.strip() else {}
have = conf.get("cgroup-parent")
if have not in (None, name):
    sys.exit(f"daemon.json already has cgroup-parent {have!r}; nothing was changed")
if exists and have is None:
    shutil.copy2(path, path + ".before-ceiling")
conf["cgroup-parent"] = name
with open(path + ".new", "w") as f:
    json.dump(conf, f, indent=2)
    f.write("\n")
os.chmod(path + ".new", os.stat(path).st_mode & 0o777 if exists else 0o644)
PY
dockerd --validate --config-file "$json.new"

cat > /etc/systemd/system/$slice <<UNIT
[Unit]
Description=CPU ceiling for Docker containers

[Slice]
CPUQuota=${CEILING_CPUS}00%

[Install]
WantedBy=slices.target
UNIT
mkdir -p "$(dirname $dropin)"
cat > $dropin <<UNIT
[Service]
Slice=$slice
CPUWeight=1000
UNIT
systemctl daemon-reload
systemctl enable --now $slice
mv "$json.new" "$json"
# Docker refuses a fourth start within a minute unless its count is cleared.
systemctl reset-failed docker.service docker.socket 2>/dev/null || true
systemctl restart docker || { echo "Docker did not restart. Run the undo commands."; exit 1; }

# Say "done" only once it has been read back: the limit, where dockerd runs, and where a new container lands.
max=$(cat /sys/fs/cgroup/$slice/cpu.max 2>/dev/null || true)
cg=$(systemctl show docker.service -p ControlGroup --value)
seen=$(docker run --rm --cgroupns=host alpine cat /proc/self/cgroup </dev/null || true)
case "$max|$cg|$seen" in
  "${CEILING_CPUS}00000 100000|/$slice/docker.service|0::/$slice/docker-"*) ;;
  *) echo "NOT CONFIRMED: limit '$max', dockerd in '$cg', a new container in '$seen'. Run the undo commands."; exit 1;;
esac
echo "done: new containers now share $CEILING_CPUS CPUs"
outside=$(find /sys/fs/cgroup -type d -name 'docker-*.scope' -not -path "/sys/fs/cgroup/$slice/*" | wc -l)
[ "$outside" = 0 ] ||
  echo "NOT held: $outside running container(s) outside the ceiling. Restart each; one naming its own parent stays outside."
CEILING
