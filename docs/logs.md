# Logs and troubleshooting

The gateway writes down what it does: starting, reloading your config, connecting to Slack, and anything that failed. Look here
first when something doesn't work.

## Read the log in the app

Open **Activity**.

![The Activity page: counts of events, errors, info lines and warnings above a list of log lines, with one error highlighted](../assets/docs/logs-activity.png)

- **All**, **Info**, **Warn** and **Errors** filter the list, and **Search logs** finds words in it.
- Select a line with an arrow to read all of it.
- The page refreshes every 30 seconds. **Open Live Stream** opens a small window that adds lines as they are
  written. Scroll up to read without the view moving, and press **Scroll to bottom** to follow again. You can copy what it shows.

The page shows the last 500 lines at most. For older ones, open the file.

## Read the log file

```bash
tail -f ~/.hundredfold/logs/gateway.log
```

The file starts again when it reaches 25 MB, and the previous one is kept as `gateway.log.1`. Times are in UTC. Tokens and keys the
gateway recognises are removed from each line, but read a log through before you share it: it can still contain names and paths.

An agent's own work is not in this log. Open its chat for that.

## The gateway is slow to answer

Two warnings say where the time went.

| What it says | What it means |
|---|---|
| `Event loop was blocked for at least 12000 ms (process CPU 11000 ms, memory 500 MB)` | Nothing was answered during that time, and nothing else ran. CPU close to the duration means the gateway was computing. CPU far below it means it was waiting on a disk, a lock or another program, or was not being run at all |
| `Slow request: POST /api/... was answered 200 after 8000 ms` | That request took 5 seconds or more to be answered. Time spent waiting behind a blocked event loop is not counted, so look for the first warning too |

A caller that gave up on a change has not necessarily lost it. The gateway may still make the change once it is free, so check
before you send it again.

## See more detail

Choose a level in **Settings > Logging**, or in `config.yaml`, then run `hundredfold restart`:

```yaml
logging:
  level: debug     # debug, info, warn or error
  stdout: true     # also print to the terminal
  file: true       # write logs/gateway.log
```

Go back to `info` afterwards. `debug` fills the file quickly.

## The gateway won't start

Run it in the foreground, so that you see the error:

```bash
hundredfold status
hundredfold start
```

| What it says | What to do |
|---|---|
| `does not exist. Run "hundredfold setup" first` | There is no instance here yet. Run `hundredfold setup`, or add `-i <name>` if you meant [another instance](instances.md) |
| `Invalid YAML in ...` | A typing mistake in `config.yaml`, often indentation. The line number is at the end of the message |
| `Invalid config at ...` | The file is readable but a value is wrong. Each problem is listed with its key |
| `Refusing network-exposed gateway without auth` | `gateway.host` opens the gateway to your network while `gateway.authDisabled` is on. Remove `authDisabled`. See [Security](security.md) |
| `its native database module (better-sqlite3) ...` | The install is incomplete, or Node.js changed since. The message gives the command that repairs it |

## The port is taken

`port 7777 is owned by another hundredfold instance` means another instance has it, and the message names it.
`port 7777 is in use by another program` gives the program and its process id.
Where the gateway can't read what the program is, the message is `port 7777 is in use by pid <n>`.

Give this instance a different port, then start it:

```bash
hundredfold setup --port 7780
```

`setup` keeps everything else as it is.

## An engine doesn't answer

| What you see | What to do |
|---|---|
| `Engine "claude" is not available` | The gateway can't find the program. Install the engine, or put its full path in `engines.claude.bin`. A gateway started by a service often has a shorter `PATH` than your terminal |
| `no Claude credentials at ...` in the log | Claude Code is signed out. Run `claude auth login` as the user that runs the gateway |
| Another engine fails on its first message | Run that engine once in a terminal and sign in. See [Engines](engines.md) |
| `Budget limit exceeded for agent ...` | The agent reached its monthly cap. See [Spending caps](spending-caps.md) |
| The chat is waiting for a limit to reset | See [Usage limits](usage-limits.md) |

`hundredfold limits` shows whether each engine is installed and what the gateway knows about its allowance.

## A change to the config did nothing

- Look for `Failed to reload config` in **Activity**. The gateway keeps the last good settings until the file is fixed.
- Some settings [need a restart](configuration.md#when-a-change-applies).

## The dashboard doesn't update

If pages load but nothing changes until you refresh, the live connection is being blocked. This happens behind a reverse proxy
that changes the `Host` header or doesn't pass WebSockets. See [Behind a proxy or tunnel](behind-a-proxy.md).

## Related

- [Configuration](configuration.md)
- [Command line](cli.md)
- [Engine sign-ins](engine-logins.md)
- [Alerts](alerts.md)
