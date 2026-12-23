# Run an agent on another machine

An agent can do its work on another machine over SSH, while the gateway stays where it is. Use this when the gateway runs on a
small always-on box and the code, the builds or the graphics card are on a bigger one.

Everything the agent does with files and commands happens on the other machine, called the host here. Its chats, Todos and
settings stay on the gateway.

It works with **Claude Code**, **Pi**, **opencode** and **Muse Code**. You need to be comfortable with SSH and with mounting a
folder over the network.

**Only use a machine you trust as much as the gateway.** The agent runs there with no permission prompts, and the host can read
your instance's home folder, including its secrets.

## What the host needs

- The agent's engine, installed and signed in on the host. For opencode that is `opencode auth login`; for Muse Code,
  `muse login`; for Pi, its providers in `~/.pi/agent/models.json`.
- Node.js.
- Hundredfold, at exactly the gateway's version. Don't set it up or start it there. If the versions differ, the chat fails, and the
  message gives the commands that copy the gateway's own build there.
- SSH from the gateway with a key and no password prompt. Connect once by hand first, so the gateway knows the host's key.
- `sshfs`, and SSH from the host back to the gateway, for the mount below.

Check that the programs are found when no one is logged in. From the gateway:

```bash
ssh build-server 'command -v node hundredfold claude'
```

Each one must print a path. If `node` is missing because it comes from a version manager, log in to the host and link it:

```bash
ln -s "$(command -v node)" ~/.local/bin/node
```

## Exporting a filtered home

The host needs the gateway's home folder, for skills, notes and the org files. **Don't mount the home folder itself.** It holds
live databases, and opening one from another machine can corrupt it, even only to read it. Mount a view of the folder with the
databases hidden.

On the gateway, as root, with your own user name in place of `you`:

```bash
install -d -m 0755 /srv/hundredfold-export /srv/hundredfold-masked
cat >> /etc/fstab <<'EOF'
/home/you/.hundredfold   /srv/hundredfold-export           none  bind,private     0 0
/srv/hundredfold-masked  /srv/hundredfold-export/sessions  none  bind,ro,private  0 0
EOF
systemctl daemon-reload
systemctl start "$(systemd-escape -p --suffix=mount /srv/hundredfold-export/sessions)"
```

Keep the word `private`. Without it, the empty folder can cover the gateway's own databases too. Check both of these:

```bash
findmnt -o TARGET,PROPAGATION -R /srv/hundredfold-export   # every line says private
ls /home/you/.hundredfold/sessions                         # registry.db is still there
```

Then, on the host, mount the export:

```bash
sshfs you@gateway.example.com:/srv/hundredfold-export /mnt/hundredfold-home -o reconnect,ServerAliveInterval=15
```

Set it up in `/etc/fstab` or as a systemd unit, so that it comes back after a restart. If the databases show through the mount,
the gateway sends you an alert that names this section.

## Turn it on

Add a `remote` block to `config.yaml` on the gateway:

```yaml
remote:
  root: /srv/agents
  mount: /mnt/hundredfold-home
```

| Key | What it does | Default |
|---|---|---|
| `root` | The folder on the host that agents work in. Required | |
| `mount` | Where the gateway's home is mounted on the host. Required | |
| `claudeConfigDir` | Which Claude account folder to use on the host | the host user's own |
| `wakeMac` | Wake the host with Wake-on-LAN, using this MAC address | |
| `wakeCommand` | Wake the host with a command that runs on the gateway. Used instead of `wakeMac` | |
| `wakeTimeoutMs` | How long `wakeCommand` may take | `300000` (5 minutes) |
| `waitMs` | How long to wait for the host to answer | `240000` (4 minutes) |
| `remountCommand` | A command to run on the host if the mount is missing | |
| `mountWaitMs` | How long to wait for the mount once the host answers | `120000` (2 minutes) |
| `notifyWake` | Send you a message when an agent has to wait for the host | `false` |

There is one `remote` block for all hosts, so every host uses the same `root` and `mount` paths.

## Give an agent a host

Add these lines to the agent's file in `~/.hundredfold/org/`. They can't be changed from the app.

```yaml
name: builder
displayName: Builder
department: engineering
engine: claude
model: opus
remoteHost: build-server
remoteUser: agents
remoteCwd: /srv/agents/main
persona: |
  You are Builder. You work in the repositories under your working folder.
```

| Key | What it does |
|---|---|
| `remoteHost` | The host, as you would write it after `ssh` |
| `remoteUser` | The user to sign in as. Without it, SSH decides |
| `remoteCwd` | The folder the agent works in. It must be inside `remote.root` |
| `remoteClaudeConfigDir` | A Claude account folder on the host, for this agent only |

Make `remoteCwd` a folder that holds your repositories, not a repository itself. Hundredfold puts a link to the company's
`CLAUDE.md` there, and leaves it out if the folder is a git repository or already has that file.

For Pi and opencode, `model` is a model that the host can reach. That can be a local one, such as `ollama/gemma4:12b`.

Then check the setup:

```bash
hundredfold remote status
```

It prints a tick for each agent whose host is ready, or the reason it isn't. It never wakes a host.

## Use a host that sleeps

Set `wakeMac` or `wakeCommand`, and `remountCommand`:

```yaml
remote:
  root: /srv/agents
  mount: /mnt/hundredfold-home
  wakeMac: "aa:bb:cc:dd:ee:ff"
  remountCommand: "systemctl --user start hundredfold-home.mount"
```

When an agent gets a message and its host is off, the gateway wakes it, and the chat shows as
[waiting](session-statuses.md#when-a-chat-is-waiting) until it is ready. If the host doesn't come up in time, the message fails
and you are told.

To wake a host before you need it:

```bash
hundredfold remote wake builder
```

The remount command must mount the filtered export, not the home folder. Opening the CLI view never wakes a host.

## What is different from a local agent

- **Claude's replies don't appear word by word.** The text arrives when the reply ends. You still see which tools it uses. Pi,
  opencode and Muse Code show text as usual.
- **The CLI view** works for Claude. It isn't available for Muse Code on a host, and Pi never has one.
- **Usage limits are separate.** The Claude login on the host is its own account, with its own card on the **Engines** page. The
  reading is refreshed only while the host is awake.
- **Cost** is read from the host after each Claude reply. If the host can't be reached then, that reply has no known cost and
  does not count towards a [spending cap](spending-caps.md).
- **Files you attach** can be opened on the host. For an agent in a [closed department](departments.md), they are copied there
  first. If one can't be copied, the chat tells you and the agent carries on without it.
- **Your Claude hooks stay behind.** If you rely on one as a safeguard, add it to the Claude settings on the host.

If the host's Claude account reaches its limit, the agent can fall back to another engine or account on the same host. See
[Fallback chains](fallback-chains.md). To use a second Claude account there, declare it with its host:

```yaml
engines:
  claude:
    accounts:
      builder-spare:
        remoteHost: build-server
        remoteUser: agents
        configDir: /home/agents/.claude-spare
```

## Querying the registry from a remote host

The registry is the database that holds your chats and Todos. A Claude agent on a host is refused when it tries to open it, and
the refusal names this section. Agents don't need the file: their company tools read chats and Todos through the gateway.

If you need a query of your own, run it on the gateway's machine:

```bash
ssh you@gateway.example.com "sqlite3 -readonly ~/.hundredfold/sessions/registry.db 'select count(*) from sessions'"
```

## Recovering a corrupted registry

If something opened the registry from another machine, everything that reads it can fail with `file is not a database`. The
gateway alerts you.

**Don't stop the gateway the normal way.** A clean stop can make the damage permanent. On the gateway's machine:

1. Stop whatever opened the database on the other machine. If that machine mounts the whole home folder, unmount it.
2. Kill the gateway with `kill -9 "$(cat ~/.hundredfold/gateway.pid)"`. If a service manager would restart it, stop the service
   straight after.
3. Check that nothing has the files open. This must print nothing: `fuser -v ~/.hundredfold/sessions/registry.db*`
4. Copy `registry.db`, `registry.db-wal` and `registry.db-shm` to a safe folder.
5. Move `registry.db-shm` out of `sessions/`. **Leave `registry.db-wal` where it is**, because it holds recent changes.
6. Run `sqlite3 ~/.hundredfold/sessions/registry.db 'pragma quick_check'`. If it prints `ok`, start the gateway.

If it prints anything else, the database itself is damaged. Restore a [backup](backups.md), and keep the copies from step 4.

## Limits

- Other engines can't run on a host. An agent set to one has its messages refused.
- `remote.root` is not a sandbox. It decides where an agent starts, and an agent can leave that folder.

## Related

- [Agents](agents.md)
- [Accounts](accounts.md)
- [What the chat dots mean](session-statuses.md)
- [Security](security.md)
- For contributors: [how it works](internals/remote-execution.md)
