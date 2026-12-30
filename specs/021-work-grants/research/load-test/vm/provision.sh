#!/usr/bin/env bash
# Puts Node, the built package and the guest scripts into a booted machine.
#
#   provision.sh <vm dir> <built checkout>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
dir=$1; checkout=$(cd "$2" && pwd -P)
node=$(readlink -f "$(command -v node)")
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

(cd "$checkout" && nice -n 10 corepack pnpm --filter hundredfold deploy --prod --legacy "$stage/pkg" >/dev/null)
tar -C "$stage" -czf "$stage/pkg.tgz" pkg
cp "$node" "$stage/node"
tar -C "$here" -czf "$stage/guest.tgz" guest

"$here/vm.sh" ssh "$dir" agent 'mkdir -p lt'
"$here/vm.sh" push "$dir" agent "$stage/pkg.tgz" "$stage/node" "$stage/guest.tgz"
"$here/vm.sh" ssh "$dir" agent 'mv pkg.tgz node guest.tgz lt/ && cd lt && tar xzf pkg.tgz && tar xzf guest.tgz && chmod +x node guest/fake-codex.mjs && mkdir -p bin \
  && ln -sf "$HOME/lt/node" bin/node && ln -sf "$HOME/lt/guest/fake-codex.mjs" bin/codex \
  && printf "#!/bin/sh\nexec \"$HOME/lt/node\" \"$HOME/lt/pkg/dist/bin/hundredfold.js\" \"\$@\"\n" > bin/hundredfold && chmod +x bin/hundredfold'
