# Remote (SSH) execution

Contributor notes. For how to use this, see [Run an agent on another machine](../remote-execution.md).

By default every agent's session is spawned on the machine running the
gateway — Claude Code as a real interactive TUI, Pi as a headless JSON run. An
agent that declares a `remoteHost` is spawned through `ssh` on another machine
instead, and everything it does — repository checkouts, builds, tests — happens
there.

Four engines can do this: **`claude`**, **`pi`**, **`opencode`** and **`musecode`**. Every other engine ignores
`remoteHost`, and a remote agent configured with one has its turns refused
rather than silently run on the gateway.

The motivating case is a gateway on a small always-on box (a Raspberry Pi, a
NAS, a cheap VPS) driving a powerful desktop that does the actual work. No
repository is ever cloned onto the gateway.

This is **opt-in per agent** and fails closed: without a `remote` block in
`config.yaml`, an agent naming a `remoteHost` refuses to load and says why.

## What a remote agent keeps

A remote agent is a full agent, not a degraded one:

| | Where it runs |
|---|---|
| Todos, Notes, work items, delegation, knowledge reads | The gateway, via the built-in `hundredfold` MCP server over the tunnel |
| Skills, `docs/`, `knowledge/`, `org/`, `secrets/` | The gateway, via the mounted instance home |
| Hooks (turn completion, tool events, safety prompts) | Delivered to the gateway over the reverse tunnel |
| The dashboard's live terminal view | Attached to the remote PTY (`claude`; Pi has no terminal view anywhere) |
| Repository code, builds, tests, scratch files | The remote host — the point of the feature |

The one deliberate omission is **live token-by-token streaming**, and it applies
to `claude` only: a remote Claude session runs without the per-PTY SSE proxy, so
the chat pane fills in when the turn ends rather than as it goes. Turn results,
hook-driven tool activity, and blocked-on-a-question notifications are
unaffected. A remote Pi session loses nothing here — its events come back over
the same stdout stream a local one reads, so streaming works exactly as it does
locally.

## Prerequisites on the remote host

1. **The agent CLI the agent's engine runs**, and only that one — a host that
   runs Pi agents needs no Claude Code, and vice versa.
   - `claude`: **Claude Code**, installed and signed in on the same plan the
     gateway uses. If the host uses a profile manager, see *Choosing a Claude
     Code profile* below — do not point Hundredfold at the wrapper script.
   - `pi`: **the Pi CLI**, with its providers configured in that host's
     `~/.pi/agent/models.json`. See *Running Pi remotely* below.
   - `opencode`: **the opencode CLI**, signed in there with
     `opencode auth login`. See *Running opencode remotely* below.
   - `musecode`: **Muse Code** (`muse`), signed in there with `muse login`.
     See *Running Muse Code remotely* below.
2. **Node.js**. Note the PATH caveat below — this is the single most likely
   thing to bite you.
3. **`hundredfold` at the gateway's exact version**, installed globally:
   `npm install -g hundredfold@<version>`. It is never started as a daemon there —
   it supplies the MCP server entrypoints, which are absolute paths that must
   exist on that machine. A version mismatch is refused at spawn with the
   command that fixes it.
4. **The gateway's instance home, sshfs-mounted through a filtered export.**
   Mount the export described in *Exporting a filtered home* below, never the
   home directory itself. For example:
   ```
   sshfs gateway-host:/srv/hundredfold-export /mnt/hundredfold-home -o reconnect,ServerAliveInterval=15
   ```
   Mount it from `/etc/fstab` or a systemd automount so it survives a reboot,
   and set `remote.remountCommand` so the gateway can re-establish it after a
   wake. The `remountCommand` must mount the export too, or the first remount
   after a wake puts the unfiltered home back.
### The login shell

The command that starts an engine is handed whole to `bash`, or to `sh` on a
host without it, so the login shell only has to start that: the arguments, and
the variables the gateway sets, arrive the same under `fish` as under `bash`.
A login shell may still differ in what it passes on of its own environment:
`dash`, for one, drops variables whose names are not shell names.

### The non-interactive PATH caveat

Sessions reach the remote host over a non-interactive `ssh` command, which reads
**no** shell rc file. A host whose Node comes from a version manager (nvm, fnm,
asdf) therefore looks like it has no `node` at all:

```
ssh build-box 'command -v node'     # prints nothing
ssh build-box                        # ...but node works fine once logged in
```

This matters twice over. The obvious half is that the preflight cannot find
`node` or `hundredfold`. The dangerous half is that Claude Code invokes **every hook**
as bare `node`, so without a resolvable `node` no hook could start — no `Stop`
would ever arrive and the turn would hang forever with nothing reported.

Hundredfold resolves nvm's layout directly rather than sourcing `nvm.sh` (which is
bash-only, and `/bin/sh` is `dash` on Debian-family systems including Raspberry
Pi OS), honouring nvm's `default` alias — a global `hundredfold` lives under one
version's tree, so taking the newest version instead would report hundredfold missing
on a host where it is installed perfectly well. The resolved directory is then
prepended to the session's PATH so the hook relay runs.

If your host uses something Hundredfold cannot resolve, the fix is one symlink onto the
default PATH:

```bash
ln -s "$(command -v node)" ~/.local/bin/node
```

Verify with `ssh <host> 'command -v node hundredfold'`, plus `claude`, `pi`,
`opencode` or `muse` for the engine that agent runs — each must print. `pi` needs this
as much as Claude Code does: it is an npm-installed CLI, so its shebang resolves
`node` through PATH, and a version-managed host gives a non-interactive ssh
none.

5. **Key-only SSH from the gateway.** Sessions run with `BatchMode=yes`, so a
   passphrase-locked key with no agent will simply fail. The host key must
   already be in the gateway's `known_hosts` — Hundredfold will not accept a new host
   key on your behalf.

## Exporting a filtered home

The gateway keeps its session registry, `sessions/registry.db`, in SQLite's
WAL mode. WAL relies on a shared-memory index (`registry.db-shm`) and POSIX
locks that every process using the database can see. A process on another host
sees neither: through sshfs its locks are local to its own kernel, so it finds
the database apparently unused, rebuilds the index from its own view and writes
it into the gateway's live `-shm`. Opening the file is enough. A **read-only**
`sqlite3` query does it, and from then on every registry read on the gateway
fails with `file is not a database` until the gateway is recovered (see
*Recovering a corrupted registry* below). Hundredfold's own code refuses to
open a database over a network filesystem, and a session's staged home leaves
the database files out, but neither can stop a tool run directly against the
mount.

So the live databases must not be reachable through the mount at all. Export
the home from the gateway as a bind mount with the database directories masked,
and mount that export on the remote host instead of the home. The remote host
still sees the same tree, live, with every other file readable and writable;
only the masked directories are replaced by an empty read-only one.

On the gateway, as root (paths for a home at `/home/<gateway-user>/.hundredfold`):

```bash
install -d -m 0755 /srv/hundredfold-export /srv/hundredfold-masked
echo "Not exported: on the gateway this directory holds live SQLite databases." \
  > /srv/hundredfold-masked/NOT-EXPORTED.txt
chmod 0444 /srv/hundredfold-masked/NOT-EXPORTED.txt
cat >> /etc/fstab <<'EOF'
/home/<gateway-user>/.hundredfold  /srv/hundredfold-export           none  bind,private     0 0
/srv/hundredfold-masked            /srv/hundredfold-export/sessions  none  bind,ro,private  0 0
EOF
systemctl daemon-reload
# Starting the inner mount's unit mounts the export first.
systemctl start "$(systemd-escape -p --suffix=mount /srv/hundredfold-export/sessions)"
```

- **`private` is not optional.** On most Linux systems `/` is a shared mount.
  A bind mount of a directory on it joins the same peer group, so a mount made
  *inside* the export propagates back to the source: without `private`, the
  mask lands on the gateway's own `sessions/` and hides its live database from
  the gateway itself. Check it before relying on it:
  ```bash
  findmnt -o TARGET,PROPAGATION -R /srv/hundredfold-export   # every line: private
  ls /home/<gateway-user>/.hundredfold/sessions              # registry.db is still there
  ```
- Mask every directory on the gateway that holds a database something there
  keeps open. `sessions/` is the one Hundredfold uses; add a line for any
  other service whose SQLite files live under the home (a memory service's
  history store, say). A home upgraded from a release that had Workflows may
  also have `workflows/`; nothing opens it any more, so it can stay exported.
- On the remote host, mount `gateway-host:/srv/hundredfold-export`, and use the
  same source in `remote.remountCommand`.
- To check it from the remote host, open the database through the mount. It
  must fail, and it touches nothing on the gateway:
  ```console
  $ sqlite3 /mnt/hundredfold-home/sessions/registry.db 'select 1'
  Error: unable to open database "/mnt/hundredfold-home/sessions/registry.db": unable to open database file
  ```

The gateway checks as well: each time it verifies a mount it asks whether the
registry shows through it, and if so it warns in `gateway.log` and alerts the
operator, once per host until it restarts. The session still starts.

This guards against accidents, not against a hostile remote host: that host can
already `ssh` into the gateway, which is what sshfs runs over.

## Configuration

In `config.yaml`:

```yaml
remote:
  # Every remoteCwd must resolve under this prefix on the remote host.
  root: /srv/agents
  # Where the gateway's own instance home is sshfs-mounted over there.
  mount: /mnt/hundredfold-home
  # Optional. Bring a sleeping host up. wakeCommand wins over wakeMac.
  wakeMac: "aa:bb:cc:dd:ee:ff"
  # wakeCommand: "smartplug on workstation"
  # Run on the remote once it is reachable, to bring the mount back after a boot.
  remountCommand: "systemctl --user start hundredfold-home.mount"
  # Which Claude Code profile remote sessions run as. Omit for the remote
  # user's default. An agent's remoteClaudeConfigDir overrides it.
  claudeConfigDir: /home/<user>/.claude-profiles/personal
  # How long wakeCommand may run before it is killed. Default 300000 (5 min).
  wakeTimeoutMs: 300000
  # Bound on waiting for an unreachable host. Default 240000 (4 minutes).
  waitMs: 300000
  # Bound on waiting for the mount once the host answers. Default 120000 (2 minutes).
  mountWaitMs: 120000
  # Tell the operator's chat when a turn waits on this host ("offline, waking it",
  # "up, starting"). Default false. Set true to be told. The session's own
  # status and the failure notice are sent either way.
  notifyWake: false
```

In the agent's YAML under `<instance home>/org/<department>/<name>.yaml`:

```yaml
name: builder
displayName: Builder
department: engineering
rank: senior
engine: claude
model: opus
remoteHost: build-box
remoteUser: hundredfold
remoteCwd: /srv/agents/main
persona: |
  You are Builder. You work on the main repository checked out at your
  working directory. Build and test there; record findings as Notes.
```

### Idle process limits per host

A warm process that is not serving a turn or watched in a terminal is an idle
one, and idle ones are capped per host. `engines.claude.maxLivePtys` (default 8)
caps the gateway host's own. A remote host has its own count, so its idle
processes never use up the gateway host's: `engines.claude.maxLivePtysByHost`
sets it per `remoteHost` (as written on the agent), and a host not listed
gets `maxLivePtys` for itself. Warm opencode servers on a remote host are
bounded by `engines.opencode.server.maxIdleByHost` alone. The table and the
upgrade notes are in [engines-opencode.md](engines-opencode.md#server-mode-and-the-terminal-view).

These three fields are YAML-only on purpose — they are **not** editable through
the employee-edit API. Being able to repoint where an unattended
`--dangerously-skip-permissions` session executes is not a dashboard-sized
decision.

## Choosing a Claude Code profile

If the remote host keeps several Claude Code profiles (a personal one and a work
one, say), name the one a session should use:

```yaml
remote:
  claudeConfigDir: /home/<user>/.claude-profiles/personal
```

An agent can override it, because which profile to use is a property of the
agent rather than the machine:

```yaml
remoteClaudeConfigDir: /home/<user>/.claude-profiles/alt
```

The profile reaches every remote launch: ordinary turns, auto-compaction, the
rate-limit retry and the dashboard terminal. A local agent names its profile
with `claudeConfigDir` instead (see the shipped `docs/org.md`, "Claude
profiles"). The two fields cannot be combined on one agent.

**Do not point Hundredfold at a profile-manager wrapper instead.** Those wrappers set
`CLAUDE_CONFIG_DIR` and then `unset` every `CLAUDE_*` and `ANTHROPIC_*` variable
before exec. That strips the three a session depends on — and losing
`CLAUDE_CODE_RESUME_TOKEN_THRESHOLD` lets the "resume from summary?" picker
appear in front of a PTY with nobody at the keyboard, which hangs the turn. Hundredfold
sets the variable itself and runs the plain binary, getting the profile without
the collateral damage.

Four consequences follow, all handled for you:

- **The folder-trust seed runs under the same profile.** Claude Code keeps
  `.claude.json` *inside* `CLAUDE_CONFIG_DIR`, so seeding without it writes
  `~/.claude.json` while the session reads `<profile>/.claude.json` — the trust
  dialog would still appear and the first turn would hang. The seed cache is
  keyed on the profile too, so switching profiles re-seeds rather than assuming
  the old seed still counts.
- **An unsigned-in profile is refused up front.** A profile directory with no
  `.credentials.json` makes `claude` open a login prompt nothing can answer, so
  the spawn is refused with that reason instead of hanging.
- **Bypass-permissions consent travels, or the turn is refused.** Every session
  runs with `--dangerously-skip-permissions`, which Claude Code answers with a
  one-time consent dialog on a profile that has never accepted it. When the
  gateway's own Claude `settings.json` sets `skipDangerousModePermissionPrompt:
  true`, that consent is copied into the session's staged `--settings`, as it is
  for a local named profile. Otherwise the host must hold it where Claude Code
  looks for it: `skipDangerousModePermissionPrompt: true` in
  `<profile>/settings.json`, in `.claude/settings.local.json` (at the session
  directory or its git root, as Claude Code reads it), in the host's managed settings
  (`/etc/claude-code/managed-settings.json` or a drop-in under
  `managed-settings.d/`), or `bypassPermissionsModeAccepted` in
  `<profile>/.claude.json` from accepting the dialog once. A profile with none of
  these is refused before the spawn with the setting to add. Managed settings a
  claude.ai organisation delivers over the network, or a macOS MDM profile
  (`com.anthropic.claudecode`), are not in those files, so a profile relying on
  those alone is refused too: add the setting to its `settings.json`.
- **Your `attribution` travels; your `PreToolUse` hooks do not.** A local
  named profile gets three of the gateway's own Claude settings in its
  `--settings`. A remote one gets two: `attribution` (so commits and PRs carry
  no Co-Authored-By trailer or "Generated with" line unless you ask for them)
  and the consent above. `hooks.PreToolUse` stays behind on purpose. Its
  commands name files on the gateway's host, and Claude Code treats a hook that
  cannot run (exit 127, command not found) as a non-blocking error, so a carried
  guard would fail open on every call while looking like protection. A guard
  you want on the remote belongs in that profile's own `settings.json` on the
  host, with a command that exists there; the profile's own hooks run alongside
  the gateway's relay. The remote user's default profile gets none of these: it
  runs on that user's own settings.

When no profile is configured, `CLAUDE_CONFIG_DIR` is actively *unset* for the
session, so a stray value in the remote environment cannot silently choose the
credentials and trust state a session runs with.

`hundredfold remote status` prints the resolved profile per agent. None of this
applies to a Pi agent: Pi has no profile of its own to be signed out of, so
the profile checks are skipped for it rather than refusing a host over a Claude
Code install it never touches.

### The remote login is its own account

Each remote host, user and profile is its own Claude account
(`claude@<user>@<host>`, or `claude@<host>` with no `remoteUser`, plus `:<key>`
when a profile is named; see the shipped `docs/org.md`, "Claude accounts"). Its
usage limit and engine health are recorded under that key, so a spent operator
account does not move remote sessions and a spent remote login holds back only
its own.

The Engines page reads it over SSH on the same refresh as the local accounts,
**only while the host answers**: a host that is asleep is never woken to be read,
and its card shows the last reading and its age. The reading runs the host's own
Claude CLI under the account's `CLAUDE_CONFIG_DIR` (the host's default login with
no profile), in a scratch directory, and asks it for the account's usage; the CLI
holds the login and makes the request itself, so no token is read on the host or
crosses the network, and the host shell's own `CLAUDE_CODE_OAUTH_TOKEN`,
`ANTHROPIC_*` and config-dir variables are unset for it. It runs with no hooks
and no MCP servers, and the host ends it after 25 seconds whatever the SSH
connection does. The plan comes from `claude auth status` under the same
directory. A host whose CLI is missing or signed out reads as "no live reading".
The rate-limit backoff for a remote session takes its reset time from that
account's last reading.

## Running Pi remotely

Pi is the second engine that can be relocated, and the motivating case is the
mirror image of the gateway's: the desktop has the GPU and the local models, and
the Raspberry Pi orchestrating it has neither.

```yaml
name: hound
displayName: Hound
department: engineering
engine: pi
model: ollama/gemma4:12b   # the provider/id the REMOTE host serves
remoteHost: build-box
remoteUser: hundredfold
remoteCwd: /srv/agents/main
```

The model id names a provider configured on the **remote** host's
`~/.pi/agent/models.json` — that machine is the one running the inference, so it
is the one whose providers matter. The gateway never assumes Ollama or any
specific backend.

The transport is the same `ssh` one Claude sessions use, and Pi rides it well:
its protocol is a prompt on stdin and newline-delimited JSON on stdout, and both
halves cross the connection untouched. Three differences from a remote Claude
session, all of them consequences of Pi being a batch engine rather than a TUI:

- **No remote pseudo-terminal.** The session is spawned with `ssh -T`, not
  `-tt`, so the remote process's stderr stays a separate stream instead of being
  folded into the JSON the engine parses.
- **No hooks, and no folder-trust seed.** Pi reports its result on the same
  stream it reports everything else, so nothing has to come back out of band —
  and it has no first-run dialog to pre-empt. The reverse tunnel is still opened,
  because the company toolset needs it (below).
- **The company toolset arrives as a generated extension, not an
  `--mcp-config`.** Pi loads the built-in `hundredfold` server as a module running
  in-process, and that module's imports are absolute paths. The remote copy is
  regenerated against the remote install's own `hundredfold` — which is why the
  version match is enforced there too — and reaches the gateway over the same
  reverse tunnel. The bearer *and* this session's capability are staged into a
  0600 file the remote command sources, never put on the command line, which is
  readable by every process on that host.

One asymmetry worth stating plainly. A remote Claude session has
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` stripped
from the remote login environment, because an inherited key there would silently
move a subscription session onto metered API billing. **A remote Pi session does
not strip them**, and that is deliberate: Pi has no subscription auth to fall off
— it drives whatever provider the operator configured, and for an `anthropic`
provider an inherited key is how it works at all. What a Pi session does strip is
exactly what a local one strips: the markers that tell a nested CLI it is running
inside another agent.

## Running opencode remotely

opencode is the third relocatable engine, and it rides the transport the same
way Pi does — a prompt on stdin, newline-delimited JSON on stdout, `ssh -T` so
the remote stderr is not folded into that stream.

```yaml
name: scout
displayName: Scout
department: engineering
engine: opencode
model: anthropic/claude-sonnet-5   # opencode's provider/model, as that host resolves it
remoteHost: build-box
remoteUser: hundredfold
remoteCwd: /srv/agents/main
```

The login that matters is the **remote** one: `opencode auth login` on that
machine. The gateway never reads it, and never refuses a turn over it — the same
rule that exempts remote agents from the Claude auth preflight.

Two things are staged, and one deliberately is not:

- **The company toolset is an `OPENCODE_CONFIG` file**, which makes this the
  simplest of the three wirings: opencode reads a real MCP config, so the
  session's resolved server set is re-pointed at the remote install exactly as
  Claude's is and written as opencode's own `mcp` block. Mode 0600, because the
  projected `environment` carries this session's capability. The bearer still
  comes from `<HUNDREDFOLD_HOME>/gateway.json` over the reverse tunnel.
- **`OPENCODE_DISABLE_AUTOUPDATE=1`**, so a self-upgrade between two turns of one
  session cannot swap the binary under a conversation opencode is still holding.
- **Nothing relocates opencode's data directory.** There is no opencode
  equivalent of Pi's staged `--session-dir`, and that is on purpose: opencode's
  session store and its `auth.json` live side by side under the remote user's
  home, so moving the store would take the login with it and every turn would
  start unauthenticated. opencode generates its own session ids, so concurrent
  sessions in that one store cannot collide the way Pi's would.

The `ANTHROPIC_*` asymmetry described for Pi above applies to opencode for the
same reason, and a little more broadly: opencode reads provider keys for many
providers, and none of them are stripped from the remote login environment. It
has no subscription auth to fall off, and for a key-authenticated provider an
inherited key is how it works at all.

## Running Muse Code remotely

Muse Code is the fourth relocatable engine. A turn's host is `muse serve`
speaking MSP, one JSON message per line on stdin and stdout, so it rides the
same `ssh -T` transport as Pi and opencode, with the same argv it gets locally.

```yaml
name: scout
displayName: Scout
department: engineering
engine: musecode
model: muse-spark-1.3
remoteHost: build-box
remoteUser: hundredfold
remoteCwd: /srv/agents/main
```

The login that matters is the remote one: `muse login` on that machine (or
`META_API_KEY` in its login environment). The gateway does not check it before
a turn; a turn that finds it signed out fails with Muse's own `authRequired`,
said as "run `muse login` on the host the session runs on".

What is staged, and what is not:

- **The company toolset is not a file.** Muse takes its MCP servers per session
  in `session/start` and `session/resume`, so the session's resolved set is
  re-pointed at the remote install and the reverse tunnel exactly as Claude's
  is, and then sent over the ssh channel's stdin. The capability in the hundredfold
  server's environment is never written to that host's disk or command line.
  The bearer comes from `<HUNDREDFOLD_HOME>/gateway.json`, as for every engine.
- **Workspace trust needs nothing staged.** Every host is started with
  `--trust-workspace`, which trusts the working directory for that run only, so
  no first-run question can block an unattended turn and nothing is saved in
  the remote user's `~/.config/muse/trust.json`.
- **Nothing relocates Muse's session store.** It sits beside the login under
  the remote user's home, as opencode's does. A remote session's conversation
  therefore lives on that host: the same agent's later turns resume it
  there, and a session that moves between the gateway and a host starts a new
  conversation carrying the recent messages, as any engine change does.
- **No dashboard terminal view.** Muse's terminal view resumes the session's
  conversation in a local `muse`, and the conversation is on the other host, so
  the terminal says so instead of opening; the transcript shows each turn.

Image attachments are read on the gateway and sent inline, as locally; any
other attachment is named in the prompt as the session's staged home sees it.

The Engines page's Muse Code card is the gateway's own login: usage a remote
host reports is not recorded there, since that host may be signed in to
another account. A quota a remote turn hits still ends the turn as a usage
limit, so the session moves along its fallback chain as usual.

## Interrupting a remote Pi, opencode or Muse Code turn

Killing the local `ssh` client is not enough for these three engines, and the
gateway no longer pretends it is. A Claude session runs on `ssh -tt`, so when
its client dies the remote pty hangs up and `claude` gets SIGHUP. Pi and
opencode run on `ssh -T` — no tty, because a tty would fold their stderr into
the JSON stream — and sshd does not signal a no-tty command when its channel
closes: the process's pipes go dead, and one that ignores EPIPE simply carries
on. opencode does. On a real host an interrupted remote opencode ran for
eighteen minutes past its "kill" and committed into the worktree that its
successor had already been resumed on.

So a batch turn's remote command records the agent's pid and start time
before `exec` — `printf '%s\n%s\n' "$$" "$(ps -o lstart= -p $$)" >
<session home>/tmp/engine.pid`, where `exec` hands that same pid (and start
time) to the agent — and an interrupt, a turn timeout or a gateway shutdown
runs a control `ssh` that terminates the recorded process **and every
descendant it still has**, before the local client is signalled. The
descendants matter: opencode starts each bash-tool command in a session of its
own, so a `pnpm test` it launched is reachable only by walking the tree.
SIGTERM first, SIGKILL after a five-second grace. Before anything is signalled
the pid is checked against the recorded start time and, failing that, against
the agent's binary in argv — either alone has a hole (a shim exec's `node`, a
clock step moves every start time) — so a recycled pid is left alone; the
file is removed once the process it named is known to be gone.

The order is the point. The turn settles when the local client closes, and the
session queue starts the next turn on that settle. Killing the remote agent
first means the channel closes because the agent **exited**; the settle then
waits for the kill to report — the descendant sweep is still running when the
channel closes — so the next turn cannot start beside a process that is still
editing the same worktree. If the host cannot be reached, the client is killed
anyway and `gateway.log` warns that the remote process may still be running.
Two edges get a second look: an interrupt that lands while the turn is still
connecting, before the pid is recorded, finds nothing to kill — so when the
client then closes on the gateway's own signal the kill runs once more; and a
client that drops on its own (ssh exit 255, a network blip) has the remote
agent killed before the turn is allowed to settle.

One more guard covers a gateway that died without shutting down. `hundredfold
restart` kills live turns on the way out, but a crash does not, and the
restart-resume path would then start a fresh turn beside the survivor. So every
remote batch turn first reaps whatever the session's pid file still names —
turns are serialised per session, so a live process there can only be one that
outlived its gateway turn. Usually a single cheap control connection answering
`already-gone`; when it finds something, `gateway.log` says so.

## Pi, opencode or Muse Code as the fallback when Claude hits its limit

An engine's `fallback` chain works for remote agents, with one rule: a
substitute must be an engine that can follow the session onto its host, and be
installed there. A link to `musecode` (`{engine: musecode, model: muse-spark-1.3}`)
runs `muse` on the agent's host like any other remote turn; on a host with
no `muse` it is passed over as `not-installed`, with the host named (see
[fallback-chains.md](fallback-chains.md#why-a-link-is-passed-over)).

```yaml
engines:
  pi:
    # The default a substituted turn runs on, and — on a gateway with no Pi CLI
    # of its own — the only model id the registry knows pi serves.
    model: ollama/gemma4:12b
  claude:
    fallback: [pi]
    # Optional, and usually unnecessary: which model survives the swap. Without
    # a mapping the pin is simply dropped and pi runs on `engines.pi.model`,
    # which is the right answer nearly always — a model id belongs to exactly
    # one provider, so carrying an Anthropic pin across is how a swap ends in
    # `model_not_found`. A target the registry does not list for pi is refused
    # with a warning and falls back to the same default.
    fallbackModelMap:
      opus: ollama/gemma4:12b
```

With that, a remote Claude agent that hits an Anthropic usage limit hands the
turn to Pi **on the same desktop**, against a model that machine serves locally,
and carries on. Without it — or with a chain naming an engine that cannot go
remote — the turn waits the limit out on the host that already owns the work,
which is what it did before.

Four things this gets right that are easy to get wrong:

- **The substitute is told where to run.** A rate limit is the one moment a turn
  is respawned rather than resumed, so the remote target — host, user, working
  directory *and* Claude profile — is restated; otherwise the fallback turn would
  quietly come back on the gateway, or come back under the wrong profile.
- **Each engine stages its own `$HUNDREDFOLD_HOME` on the remote host**, under
  `~/.hundredfold-remote-stage/sessions/<session>__<engine>`. The substituted-from
  engine's session is not torn down — a remote Claude PTY stays warm and takes
  its next turn through the same connection — and its hook relay re-reads
  `gateway.json` on every hook. A shared directory would have the substitute's
  staging repoint that relay at a tunnel which dies with the substitute.
- **A substitute that cannot start is reported, not swallowed.** The session's
  engine has already been flipped by the time it runs, which is enough to make a
  thrown spawn look stale to the turn runner and be dropped — leaving the session
  at `running` with nothing said. It is caught where the flip happened and
  settled as a failed fallback carrying the real reason.
- **Availability is asked of the remote host, not the gateway.** A Raspberry Pi
  orchestrator has no `pi` CLI on it and does not need one. The check reads what
  the last spawn learned about the remote host's PATH; a host that has never been
  probed is treated as unknown rather than as empty, so the substitution proceeds
  and a genuinely missing binary is reported by the spawn, with the PATH
  diagnosis this layer cannot give.

## Where the company's rules come from

A local agent reads `CLAUDE.md` for free: its working directory *is* the
gateway's instance home, so Claude Code finds it there. A remote session's
working directory is the workspace instead, so the rules would simply be absent.

Hundredfold links them in: on every spawn, `<remoteCwd>/CLAUDE.md` becomes a symlink to
the mounted `CLAUDE.md`. Two guards, because this writes into a directory the
operator owns:

- **Never over a real file.** An existing `CLAUDE.md` — a repo's own, or one you
  wrote — is left exactly as it is.
- **Never inside a git working tree.** A directory containing `.git` is skipped
  entirely. An untracked file dropped into a checkout would show up in
  `git status` and be deleted by `git clean -fdx`.

Both cases are logged rather than passed over silently. A department-scoped
agent gets none of this (see "Department-scoped employees" below).

This is why **`remoteCwd` should be a workspace root, not a checkout**: point it
at a directory that holds repositories in subfolders. The rules then sit beside
them at the workspace root, where every repo can see them and none of them owns
the file.

```
/srv/agents/main/             <- remoteCwd
  CLAUDE.md                   <- linked to the gateway's, never in a repo
  some-service/               <- cloned here
  another-repo/               <- and here
```

## Department-scoped agents

An agent in a `scoped` or `dedicated` department (see the instance's
`docs/org.md`) is staged differently, because the farm and the linked
`CLAUDE.md` above would hand it the whole company home:

- **Its working directory is its department's stage directory on the host**,
  `<remote.root>/.hundredfold-departments/<slug>/`: the department's generated
  `CLAUDE.md` and the skills it allows, the same content as the local stage
  directory. Before every scoped spawn the gateway sends the file set as a tar
  stream over ssh into `.hundredfold-departments/.<slug>.incoming-<random>/` and a
  script applies it file by file: changed files are renamed over the old ones,
  directories are made and never renamed over one that exists, extras go, and
  incoming directories older than an hour are reaped. The directory itself is
  never replaced, so its path (which the transcript slug and the trust key come
  from) stays put. The path is not keyed by instance, unlike the local stage
  directory: `remote.root` is the instance's own on a host, so two instances that
  share a host need different `remote.root` values. Nothing is cached, so a wiped or edited copy is restored by
  the next spawn. The sync runs inside the per-host lock, after the session's
  home and the assets and before the folder-trust seed.
- **Its instance home links nothing.** A variant of the farm script makes the
  home with `gateway.json`, `tmp/` and the stage marker only, keeps the reaping,
  the lock and the asset report, and removes any link a farm rebuild left there.
  No `CLAUDE.md` is linked anywhere. `FARM_SCRIPT` itself is unchanged.
- **Nothing above it is read.** For a Claude agent: Claude Code loads `CLAUDE.md`, `CLAUDE.local.md`
  and `.claude/` instructions from every directory above its cwd, and an
  unscoped colleague whose `remoteCwd` is `remote.root` has the company
  `CLAUDE.md` linked there. The scoped session's settings list every such path
  above the stage directory, as configured and as the host resolves it, in
  `claudeMdExcludes`. A scoped spawn is refused on a host whose `claude --version`
  is older than 2.1.288, the oldest build verified to honour it (asked once per
  host and binary), and when the sync does not report the real path. The
  exclusions cover every directory above the stage directory, so with no
  Claude profile configured and `remote.root` under the remote user's home, that
  user's `~/.claude/CLAUDE.md` and `~/.claude/rules/` are skipped as well; a
  profile's own `CLAUDE.md` lives in the profile and still loads. No remote agent, scoped or not, may have a `remoteCwd`
  in `<remote.root>/.hundredfold-departments`.
- **Its own `remoteCwd` is its work area**, named in the session's prompt and
  created on the host if it is missing. It
  must not be, contain or lie inside `<remote.root>/.hundredfold-departments` or
  `remote.mount`, and the mount must not overlap the departments directory; the
  agent is refused at load otherwise. At spawn the work area and the stage
  directory must also stay clear of the host's own stage directory
  (`~/.hundredfold-remote-stage`), which holds every session's gateway token; if that is
  not known, the spawn is refused.
- **A scoped opencode agent** gets the same confinement as locally, staged on the host: its `CLAUDE.md` and
  skills are named by the path the host resolves the stage directory to, its config home and empty opencode home
  are built in the session's home there, and the server starts from an empty environment (`env -i`) holding only
  the allow-listed names of the remote login's environment, so a provider key in the host's profile reaches nothing;
  keys of the declared opencode accounts its session may reach are added back from the session's 0600 files. The
  folder-trust seed and `claudeMdExcludes` are not used, and the host's opencode must be 2.0.32 or newer, in server
  mode, or the turn is refused. See [opencode engine](engines-opencode.md#department-scoped-agents).
- **The scope is the gateway's**, exactly as for a local scoped session. The
  environment file carries `HUNDREDFOLD_DEPARTMENT`, and the hundredfold MCP server on the
  host attaches files only from the work area and the stage directory.
- **Chat attachments are copied in.** With nothing linked from the mount, the files attached to a message are
  sent over SSH into `chat-attachments/` in that session's own home before the turn starts, and the prompt names
  them there; no other session's uploads are reachable from it. A file that cannot be delivered (the copy fails,
  it is over 50 MB, or the file-read policy refuses it) is left out, the message tells the agent so, and the chat
  shows a notice. The copies go when the session's home is reaped, after seven days without a turn that stages it.

This is the same guardrail as locally, not a sandbox: the session's shell can
still reach the mounted instance home.

## The sandbox root

`remoteCwd` must resolve under `remote.root`, checked when the org loads and
again immediately before the spawn command is built. Traversal is normalized
away first, and a sibling that merely shares a prefix (`/srv/agents-other`
against `/srv/agents`) is refused.

This does not stop a determined prompt from `cd ..`-ing out of the directory
once the session is running. It is not a sandbox. What it does is bound the
realistic accidental blast radius of running unattended with
`--dangerously-skip-permissions` on a machine somebody also uses for other
things, which is the failure actually worth designing against.

## How the pieces reach back

The gateway's hook endpoint only accepts loopback connections, and that check is
not relaxed for remote sessions. Instead the session's `ssh` carries a reverse
forward (`-R`) from a free port on the remote host back to the gateway's own
port. The remote `hook-relay.mjs` and the remote MCP servers talk to
`127.0.0.1:<forwarded port>`, so their requests arrive at the gateway as genuine
loopback traffic with no change to the authentication path at all.

The port is probed on the remote immediately before the spawn, and the session
is started with `ExitOnForwardFailure=yes`. If something claimed the port in
between, `ssh` exits at once instead of running a session whose hooks could
never arrive — a fast, visible failure rather than a turn that hangs forever.

Each session gets its **own** `$HUNDREDFOLD_HOME` on the remote host, at
`~/.hundredfold-remote-stage/sessions/<session id>`: a directory of symlinks into the
mount, rebuilt on every spawn, with two exceptions — `gateway.json` (staged for
real, naming that session's forwarded port) and `tmp/` (a real local directory,
because per-session files churn there and a network filesystem is the wrong
place for it).

Per session rather than per host, because `gateway.json` names a port that is
allocated per spawn. With one shared copy, any second prepare — another agent
on the same box — rewrites the port a live session's hook relay is about to
read. The relay swallows a failed POST by design, so that turn would run to
completion with no `Stop`, no `PreToolUse` policy, and nothing reported
anywhere. Stale session directories are reaped after seven days by the same
script that rebuilds the farm.

`hook-relay.mjs` and `remote-trust-seed.mjs` are staged as real copies at
`~/.hundredfold-remote-stage/` itself — deliberately outside every session's farm, so
the farm rebuild cannot turn them back into symlinks into the mount. Hooks fire
many times a turn, and a relay that cannot run because the mount blipped would
take the turn's completion signal with it. Their presence is re-checked on every
spawn (the farm script reports it, at no extra cost), so a wiped stage restages
itself rather than staying broken until the gateway restarts.

`HUNDREDFOLD_GATEWAY_URL` (pointing at the tunnel) and `HUNDREDFOLD_GATEWAY_TOKEN` are written
into a 0600 shell fragment under the session's `tmp/` and sourced by the remote
command. The system prompt tells every session both are already exported, and
every documented `curl` in it — delegation included — depends on that being
true. They are sourced from a file rather than inlined into the remote command
because a command line is readable by every process on that host.

## The company toolset after a restart

A turn gets the built-in `hundredfold` MCP server only while the gateway's authed
health probe passes, and the probe starts over at boot and on every config or org
reload. A turn that reaches its launch while a probe is in flight or due for its
retry waits for it, as after a first probe that timed out on a busy boot. An outage
that has failed three probes in a row holds no turn: those run without the
toolset, and a warm Claude Code process started that way is restarted (with
`--resume`) by the first turn that can attach it.

Claude Code lists a resumed conversation's MCP tools as disconnected while the new
process is still connecting to them. That notice alone is not a lost connection.

## When the host is off

A desktop is usually off, so this is part of the feature rather than an error
case. When a turn starts and the host is unreachable, the gateway sends the wake
(`wakeCommand`, else a Wake-on-LAN magic packet), moves the session to
`waiting` (see [session statuses](session-statuses.md)), tells the operator, and
polls until `waitMs` runs out.

The operator hears about a wait twice: when it starts ("offline, waking it", or
"up, waiting for the mount") and when the host is ready ("up, starting"). On a
host that is powered on and off on a schedule that is noise, so by default
neither message goes to any connector. Set `remote.notifyWake: true` to receive
both. The session shows `waiting` with its reason in the dashboard either way,
and a host that never comes up after a wait began still sends its failure
message: that one needs the operator whatever this is set to.

A `wakeCommand` gets `wakeTimeoutMs` (default five minutes) to finish. That is
deliberately generous: a real startup path is not a fire-and-forget packet — it
may probe reachability, read a power state over the network, press a physical
ATX button and then wait for the machine to POST. Killing it partway through can
land between the state read and the press, so nothing wakes and the turn simply
times out. Give the command room to complete rather than backgrounding it, so
its exit code and stderr are still yours to read when it fails. On success the
turn proceeds; on timeout the turn fails with a message naming the host.

A host that has just booted usually answers ssh before its sshfs has connected,
so a turn then waits up to `mountWaitMs` (default two minutes) for the mount,
checking every `probeIntervalMs`. Like a host wait, this moves the session to
`waiting` and tells the operator, and stopping the session ends it. While sshfs
is still connecting the mountpoint is already a live FUSE mount and a read on it
blocks, so each sentinel read is cut short on the host after a few seconds and
counted as "not ready yet". When the sentinel is missing, `remountCommand` is
run, at most once per check. It is not run over a mount that is only slow to
answer, except once when reads have hung for the whole wait, so a command that
clears a dead mount before remounting can still heal it. Turns that start while
a check is in flight on the same host share its answer: one remount and one wait
between them. A sentinel that belongs to some other directory fails the turn at
once, since waiting will not change what is mounted there. The failure says which
it was: timed out, missing or mismatched. A check under way when the wait runs
out is finished first, so a turn can run past `mountWaitMs` by up to about a
minute and a half when reads hang and remounts are slow.

The gateway kills `remountCommand` after 60 seconds (less near the end of a wait,
but never under 15), so give the command its own connect timeout (for sshfs,
`-o ConnectTimeout=10`) rather than letting it hang on a network that is not up
yet; its exit code and stderr are logged either way.

Two deliberate asymmetries:

- **The dashboard's terminal view never wakes anything.** Opening a tab should
  not boot someone's machine, so the idle path probes and reports rather than
  waking.
- **Nothing is written to the engine-health store.** That store is keyed by
  engine *name* and is consulted for every session, so recording "claude is
  unavailable" because one desktop is asleep would hold back every local
  agent's turns too.

`hundredfold remote status` reports what a turn would find right now, without waking
anything. `hundredfold remote wake <agent>` brings a host up without queueing work
into it. Neither is on the turn path — a turn wakes and verifies its own host,
because making that depend on somebody remembering to run a command would put
"the session silently never started" back on the table.

## Querying the registry from a remote host

Never open a gateway database through the mount, whatever the tool: the
`sqlite3` CLI, Python's `sqlite3`, a database GUI or a `-readonly` flag all
take the same route (*Exporting a filtered home* explains why). A remote
`claude` session's command policy refuses a command that names one (see *Known
limits* for what it cannot see). The safe routes, in order of preference:

1. **The gateway's API.** The `hundredfold` MCP tools a session already has
   (sessions, messages, Todos and their comments) read the registry on the
   gateway, inside the process that owns it.
2. **A query run on the gateway host.** Same host as the gateway, so its locks
   and shared memory are the real ones, and SQLite supports this:
   ```bash
   ssh gateway-host "sqlite3 -readonly ~/.hundredfold/sessions/registry.db 'select count(*) from sessions'"
   ```
   Keep it short. A long read holds back the gateway's checkpoints, and the
   `-wal` file grows until it ends.
3. **A snapshot, for anything heavy.** Make it on the gateway with
   `VACUUM INTO`, which writes a standalone, rollback-journal copy (`.backup`
   would keep the WAL flag), then copy it over and work on the copy:
   ```bash
   ssh gateway-host "sqlite3 -readonly ~/.hundredfold/sessions/registry.db \"vacuum into '/var/tmp/registry-snapshot.db'\""
   scp gateway-host:/var/tmp/registry-snapshot.db . && ssh gateway-host rm /var/tmp/registry-snapshot.db
   ```
   Write it to a directory on disk, not `/tmp`: many distributions mount
   `/tmp` as a tmpfs, which holds the whole copy in memory beside the running
   gateway. It needs free space for a full copy, and on a large registry it
   takes a while. A snapshot is an ordinary file: opening it anywhere is
   harmless.

## Recovering a corrupted registry

The symptom is every registry read failing with `SqliteError: file is not a
database` (or `database disk image is malformed`): session reads, comments,
connector messages. The gateway logs it, alerts the operator and reports
`database.status: "fault"` on `/api/status`. It does not try to repair the
file itself, and it must not be stopped gracefully: a clean shutdown closes the
last connection, and SQLite checkpoints the WAL into the database on that
close, through the damaged index, which can make the corruption permanent.

On the gateway host:

1. **Stop whatever opened it from elsewhere.** Find the remote process or
   mount that touched the database and end it, or the damage comes back after
   the restart. If the remote host mounts the whole home, switch it to the
   filtered export first.
2. **Kill the gateway with SIGKILL**, and keep its supervisor from restarting
   it until step 5. For a systemd unit:
   `systemctl --user kill -s SIGKILL <unit> && systemctl --user stop <unit>`;
   otherwise `kill -9 "$(cat ~/.hundredfold/gateway.pid)"`.
3. **Check nothing still has the files open**:
   `fuser -v ~/.hundredfold/sessions/registry.db*` must print nothing.
   Kill anything it lists the same way.
4. **Keep a copy, then move the index aside.** Copy `registry.db`,
   `registry.db-wal` and `registry.db-shm` into a dated directory under
   `sessions/backups/`. Then move `registry.db-shm` out of `sessions/`.
   **Leave `registry.db-wal` where it is**: it holds committed transactions
   not yet written into the database, and SQLite rebuilds the index from it.
5. **Check, then start.** `sqlite3 ~/.hundredfold/sessions/registry.db 'pragma quick_check'`
   must print `ok` (closing that connection also folds the WAL into the database). Then
   start the gateway and confirm `/api/status` reports the database `ok`.
   Sessions that were running are marked interrupted and resume as after any
   restart.

If `quick_check` reports errors, stop there: the database itself is damaged,
not just its index. Restore the newest copy under `sessions/backups/` instead,
and keep the copies from step 4 for diagnosis.

## Known limits

- **A remote turn's cost waits on the host.** Claude Code writes its transcripts,
  its sub-agents' included, on the remote host. When a turn ends, and when the
  session goes quiet after working between turns, the gateway runs
  a short Node script there over SSH that prints the usage of the turn's requests,
  and prices it as it does a local turn's. That takes at most 10 seconds, retries
  included. If the host cannot be reached, the read is cut short, or the two
  clocks are more than ten minutes apart, the cost is recorded as unknown (`unpricedTurns` in the cost
  report), never as part of the real figure. So is what a session spent between
  turns and had not yet counted when the gateway stopped.
- **A lost `Stop` hook cannot be recovered from the transcript**: that recovery
  reads only the gateway's own disk, so a genuinely stalled remote turn fails
  rather than recovering its text.
- **No status-line readings**, since the recorder would write where the gateway
  cannot read. The account's own usage reading over SSH (above) stands in for
  them; a host asleep since boot has none.
- **Attachments are renamed for the host.** A file under the instance home is
  named as the session's staged home sees it; one the mount cannot reach is
  copied into `uploads/` first (`shared/remote-attachments.ts`). A
  department-scoped session gets copies of its own instead (see
  [above](#department-scoped-agents)).
- **The write guardrail is defence in depth, not a sandbox.** The `PreToolUse`
  policy refuses writes to an instance-home-shaped path outside the verified
  mount, and understands `/`, `~/` and `$HOME/` targets. It cannot see a path
  assembled at runtime, one built inside `python -c`, or one reached through a
  relative `cd`. The **mount sentinel** is the primary guard precisely because
  it does not read the command at all: it is verified before every spawn and
  refuses to start the session when the mount is not live. The policy also errs
  towards over-blocking — it refuses when a write-shaped command mentions an
  offending path anywhere, not only as its target — which is the safe direction
  for a rule of this kind.
- **The database refusal reads the command's text too.** It refuses a literal
  path to a `.db`, `-wal`, `-shm` or `-journal` file under the mount, the
  gateway's home or the session's staged home, quoted code included, and a glob
  or brace pattern the shell can expand to the registry there
  (`sessions/registry.d?`, `sessions/*`). It follows a `cd` within one command,
  so `cd <home>/sessions && sqlite3 registry.db` is refused too: each `cd` is
  taken to succeed, one inside `( )` ends with it, and after `cd A || cd B` a
  relative path is judged from both. After a `cd`, only a SQLite client is held
  to every database; other commands are held to the registry, and the relative
  names given to `grep` and its kin are not judged. A variable set to plain
  text earlier in the same command is followed (`d=<home>/sessions; sqlite3
  $d/registry.db`), and a `find` is refused when its tests can select the
  registry under the mount and it deletes or hands on what it finds (`-o`, `!`,
  parentheses and `-prune` are followed, and a test it does not read, such as
  `-size`, may go either way). It does
  not see a `cd` or a variable set by an earlier command, one whose value it
  cannot read from the text (`cd -`, `popd`, `d=$(…)`, a `for` loop's), a brace
  group inside another, what `find … | xargs` passes on, a file named below a
  directory a `find` selects (`-exec sqlite3 {}/registry.db`), or a script file that
  opens a database. It also loses track of a `cd` before a `case … esac` in the
  same `( )`, and of one in a `bash -c` run by `timeout` with an option that
  takes a number (`timeout -k 5 30`). The remote command of an `ssh` is not
  judged, since the paths in it name files on the host it connects to. What runs
  on this host is: the redirections, a `$( )` or backticks in its double quotes,
  the files its options name (`-E`, `-F`, `-i`) and the programs they run
  (`ProxyCommand`, `LocalCommand`, `KnownHostsCommand`). The lines of a heredoc
  fed to `ssh`, and `scp` from the gateway's home, are judged as local and so
  may be refused. The rule applies to `claude` sessions only. The filtered
  export is what actually keeps the databases out of reach.
- **Only the `claude`, `pi`, `opencode` and `musecode` engines can go remote.** Every other
  engine ignores `remoteHost`, so a remote agent configured with one has its turns
  refused rather than silently run on the gateway. `hundredfold remote status` says so
  per agent.
- **A remote Pi turn has no dashboard terminal view**, because a Pi turn has none
  locally either: it is a headless JSON run, not a TUI. A remote Muse Code
  session has none yet either: its conversation is on the remote host.
- **Secrets reach a second machine.** The gateway's API bearer token and any MCP
  server API keys are staged into 0600 files on the remote host, and the mount
  makes the instance home — including `secrets/` — readable there. This is
  inherent to a remote agent being as capable as a local one. Treat the
  remote host as being inside the same trust boundary as the gateway, and do not
  point this at a machine you would not give the instance home to.
