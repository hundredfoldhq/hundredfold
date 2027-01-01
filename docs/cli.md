# Command line

The `hundredfold` command starts and stops the gateway, and does the few jobs that are easier in a terminal than in the app. Run it on
the machine the gateway runs on.

```bash
hundredfold --help             # every command
hundredfold backup --help      # one command and its options
hundredfold --version
```

To act on [another instance](instances.md), put `-i <name>` before the command:

```bash
hundredfold -i work status
```

## Run the gateway

### `hundredfold setup`

Creates the home folder, the config and the database, and reports which engines it found. In a terminal it asks for a company name, a
name for your assistant, an engine and [who to start with](software-team.md). Run it again at any time: it adds what is missing. If the
default engine is no longer installed, it moves the home to one that is.

| Option | What it does |
|---|---|
| `-p, --port <port>` | Save this port in `config.yaml` |
| `--team software-team` | Add the [software team](software-team.md). Works on an existing home too, and never replaces your own files. Its board hooks start an agent when work is ready for you and when a Todo is done |
| `--force` | **Delete the whole home first**, with every chat and setting, and start again. It does not ask |

### `hundredfold start`

Starts the gateway in this terminal and opens the app. If it is already running, it restarts.

| Option | What it does |
|---|---|
| `--daemon` | Run in the background. The command returns once the app answers |
| `--no-wait` | With `--daemon`, return at once instead |
| `--if-stopped` | Run in the background, and do nothing if the gateway is already running or starting |
| `-p, --port <port>` | Use this port for now, without saving it |
| `--take-port` | Stop whatever is using the port, even another instance |

### `hundredfold stop`

Stops the gateway, on whatever port `start --port` put it. Takes `-p, --port <port>` and `--take-port`, as `start` does.
A program on the port that cannot be shown to be this instance's gateway is left alone unless you pass `--take-port`,
even one started from the instance's own chats.

### `hundredfold restart`

Restarts the gateway in the background. An agent can run it safely from its own chat, which carries on afterwards. Takes
`--take-port`.

### `hundredfold status`

```text
Gateway: running
  PID: 48213
  Uptime: 3h 12m 5s
  Port: 7777
  Active sessions: 4 (running: 1, total: 86)
  Server uptime: 11525s
```

## Let people and browsers in

### `hundredfold pair`

Prints a code that lets another browser in. It works once, for five minutes. `--json` prints it as JSON. See
[Sign-in and pairing](sign-in.md).

### `hundredfold unpair`

Lists the paired browsers. Give it an id from that list to remove one. `--json` prints the result as JSON:

```bash
hundredfold unpair
hundredfold unpair <id>
```

### `hundredfold operator-account`

Says which person's account is yours, the operator's. You need it when several people have an owner account, or when you are locked
out. See [People](people.md). It does not run inside an agent's chat.

| Command | What it does |
|---|---|
| `operator-account show` | Show the account, and who chose it. Takes `--json` |
| `operator-account set <email>` | Make an owner account the operator's. Lists what that closes to the others, and asks first |
| `operator-account unset` | Go back to every owner seeing everything |
| `operator-account recover [email]` | Get back in: makes the account an active owner and prints a link to set a new password |

`set`, `unset` and `recover` take `--yes` to skip the question.

## Look after your data

### `hundredfold backup`

See [Backups](backups.md).

| Command | What it does |
|---|---|
| `backup run` | Save a snapshot of every instance in the list and of the default instance, and delete old ones. Options: `--root`, `--retention-days`, `--max-total-gb`, `--without-calendar-secrets` |
| `backup list` | List the snapshots. Takes `--root` |
| `backup verify <snapshot>` | Check that a snapshot is intact |
| `backup restore <snapshot> --home <dir>` | Rebuild a home. `--force` replaces what is there |

All of them take `--json`.

### `hundredfold create <name>`

Makes another instance, starts it and adds it to the list. `-p, --port <port>` sets its port. Without it, the instance gets the first
free port from 7777 up.

### `hundredfold list`

Lists the instances on this machine, with their ports and whether they are running.

### `hundredfold remove <name>`

Takes an instance off the list. `--force` also **deletes its home**, without asking. Needs the full name, such as `hundredfold-work`.

### `hundredfold nuke [name]`

Stops an instance and **deletes it with all its data**, after you type its name. Without a name, it lets you choose. It stops
the instance's gateway first, whether it runs in the background or in a terminal. If something may be that gateway and it
cannot tell, it deletes nothing and names the process and the file that records it: stop the process if it is this
instance's gateway, or delete the file if it is not, then run it again.

See [Several instances](instances.md) for all four.

### `hundredfold migrate`

Updates the skills that come with Hundredfold and lists what changed. The gateway does this by itself at each start.

### `hundredfold doctor`

Reports three things: leftovers from the product's old name, mistakes in your fallback chains, and problems with your opencode
accounts. It changes nothing. It does not check that Hundredfold or your engines are installed correctly: use `hundredfold setup` and
`hundredfold limits` for that.

| Option | What it does |
|---|---|
| `--json` | Print the findings as JSON |
| `--rename` | List what finishing the move from the old name would change |
| `--rename --apply` | Make those changes, after a snapshot. See [Upgrade](upgrading.md) |

### `hundredfold memory`

See [Memory](memory.md). Run these on the gateway's machine, from your own terminal and not from inside a chat. Memory must be on.

| Command | What it does |
|---|---|
| `memory adopt <file.jsonl> --namespace <key>` | Bring an existing mem0 bank into a store. `--store <store>` chooses it (`company` by default), `--dry-run` changes nothing |
| `memory reindex` | Send entries to the mem0 server again after it lost its data. `--store <store>` does one store |

## Engines and hosts

### `hundredfold limits`

Shows each engine: whether it is installed, its plan and models, and how much of its allowance is used. See
[Usage limits](usage-limits.md).

```bash
hundredfold limits -e claude
```

| Option | What it does |
|---|---|
| `-e, --engine <name>` | Show one engine |
| `--json` | Print as JSON |
| `--clear <key>` | Forget that an engine or account is at its limit, such as `claude`. Use it when the limit was lifted early and the gateway doesn't know |

### `hundredfold remote`

For agents that run [on another machine](remote-execution.md).

| Command | What it does |
|---|---|
| `remote status [agent]` | Check each host, without waking it |
| `remote wake [agent]` | Wake a host and wait until it is ready |

### `hundredfold grant`

Work grants make heavy commands on one machine take turns, so that many agents testing and building at once don't slow each other down.
With work grants off, `grant run` says so and runs the command straight away.

```bash
hundredfold grant run --cpus 4 -- pnpm test
```

| Command | What it does |
|---|---|
| `grant run -- <command>` | Wait for a turn, run the command and exit with its status |
| `grant list` | Show what is running and waiting on this machine. `--json` prints it as JSON |
| `grant cancel <id>` | End a waiting or running grant |
| `grant check` | Show what this machine can enforce, what is missing and how to fix it. `--json` prints it as JSON |

`grant run` takes these options, before the `--`:

| Option | What it does |
|---|---|
| `--cpus <n>` | Ask for this many CPUs |
| `--time <duration>` | Stop the command after this long, such as `90m` |
| `--wait <duration>` | Give up waiting for a turn sooner, such as `10m`. It only shortens the wait: this machine's own limit still applies |
| `--shell '<line>'` | Run one shell line instead of a command. It runs in your own shell if that is bash or zsh, otherwise in bash, or `sh` where there is no bash. A line handed to an external command never uses zsh, so one written for zsh follows bash's rules there: an unquoted `$NAME` splits, and a pattern that matches nothing stays as it is |
| `--auto` | Run the command without a grant if this machine can't run grants |

If its turn doesn't come in time, `grant run` exits with 75 and nothing has run. Ask again within ten minutes to keep the place in line.

### `hundredfold fallback migrate-opencode`

Turns the settings of opencode's `rate-limit-fallback` plugin into a [fallback chain](fallback-chains.md) and prints it. `--file <path>`
names the settings file. `--write` adds the chain to `config.yaml`, and keeps the comments in that file.

## Skills

`hundredfold skills` finds and installs [skills](skills.md) from the public registry at skills.sh. All but `list` and `remove` need
`npx` and an internet connection.

| Command | What it does |
|---|---|
| `skills find [words]` | Search the registry |
| `skills add <package>` | Install one, such as `owner/repo@skill-name` |
| `skills list` | List what is installed |
| `skills remove <name>` | Delete a skill from this instance, including one you wrote |
| `skills update` | Install the latest version of each skill you added from the registry |
| `skills restore` | Install the skills listed in `skills.json` that are missing |

`skills add` also installs the skill for your engines, outside Hundredfold. A skill is instructions that your agents follow, so read
it first.

## Custom apps

`hundredfold app` works with [custom apps](apps.md). All of these except `check` need the gateway to be running.

| Command | What it does |
|---|---|
| `app list` | List the apps, and whether each is on |
| `app check <path or id>` | Look for mistakes in an app |
| `app enable <id>`, `app disable <id>` | Turn one on or off |
| `app <id> help` | List what the app can do |
| `app <id> <function> --name value` | Run one of its functions. Use `--json '<input>'` for lists and numbers |
| `app <id> state [key]` | Show its shared data |
| `app <id> webhooks` | Show its webhook addresses. `--rotate <name>` replaces one, `--history <name>` shows recent calls |
| `app <id> timers` | Show what it has scheduled |
| `app <id> purge --yes` | **Delete the data it has stored** |

See the [apps reference](apps-reference.md).

## Related

- [Configuration](configuration.md)
- [Work grants](work-grants.md)
- [Logs and troubleshooting](logs.md)
- [Several instances](instances.md)
- [Backups](backups.md)
