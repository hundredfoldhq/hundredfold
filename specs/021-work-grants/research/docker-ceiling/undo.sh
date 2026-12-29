sudo sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)
dropin=/etc/systemd/system/docker.service.d/hundredfold-ceiling.conf
owed=/run/hundredfold-ceiling.restart-owed

# Docker is owed a restart if any part of the step is still here. The marker remembers that if this run is cut short.
cg=$(systemctl show docker.service -p ControlGroup --value)
if [ -e $dropin ] || [ -e /etc/systemd/system/$slice ] || grep -qs "\"$slice\"" "$json" || [ "$cg" = "/$slice/docker.service" ]; then
  touch $owed
fi

python3 -I - "$json" "$slice" <<'PY'
import json, os, shutil, sys
path, name = sys.argv[1], sys.argv[2]
if os.path.exists(path):
    conf = json.loads(open(path).read().strip() or "{}")
    if conf.get("cgroup-parent") == name:
        del conf["cgroup-parent"]
        if conf or os.path.exists(path + ".before-ceiling"):
            with open(path + ".new", "w") as f:
                json.dump(conf, f, indent=2)
                f.write("\n")
            shutil.copymode(path, path + ".new")
            os.replace(path + ".new", path)
        else:
            os.remove(path)
PY
rm -f $dropin
rmdir /etc/systemd/system/docker.service.d 2>/dev/null || true
systemctl disable $slice 2>/dev/null || true
rm -f /etc/systemd/system/slices.target.wants/$slice /etc/systemd/system/$slice
systemctl daemon-reload
if [ -e $owed ]; then
  # Docker refuses a fourth start within a minute unless its count is cleared.
  systemctl reset-failed docker.service docker.socket 2>/dev/null || true
  systemctl restart docker ||
    { echo "Docker did not restart (see journalctl -u docker). Fix that, then run the undo commands again."; exit 1; }
  rm $owed
fi

# Removing the file already lifted the ceiling. Stop the slice only if no container is left in it
# (with live-restore some are, until they are next restarted).
if grep -qs '^populated 0' /sys/fs/cgroup/$slice/cgroup.events; then systemctl stop $slice; fi
echo "done: the ceiling is gone"
CEILING
