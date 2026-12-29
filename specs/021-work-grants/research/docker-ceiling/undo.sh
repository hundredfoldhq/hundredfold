sudo sh -eu <<'CEILING'
slice=hundredfoldcontainers.slice
json=$(realpath -m /etc/docker/daemon.json)

python3 -I - "$json" "$slice" <<'PY'
import json, os, sys
path, name = sys.argv[1], sys.argv[2]
if os.path.exists(path):
    conf = json.loads(open(path).read().strip() or "{}")
    if conf.get("cgroup-parent") == name:
        del conf["cgroup-parent"]
        if conf or os.path.exists(path + ".before-ceiling"):
            with open(path, "w") as f:
                json.dump(conf, f, indent=2)
                f.write("\n")
        else:
            os.remove(path)
PY
rm -f /etc/systemd/system/docker.service.d/hundredfold-ceiling.conf
rmdir /etc/systemd/system/docker.service.d 2>/dev/null || true
systemctl disable $slice
rm -f /etc/systemd/system/$slice
systemctl daemon-reload
systemctl restart docker

# Removing the file already lifted the ceiling. Stop the slice only if no container is left in it
# (with live-restore some are, until they are next restarted).
if grep -qs '^populated 0' /sys/fs/cgroup/$slice/cgroup.events; then systemctl stop $slice; fi
echo "done: the ceiling is gone"
CEILING
