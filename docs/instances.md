# Several instances

An instance is one Hundredfold home with its own gateway, port, agents, chats and Todos. Run a second one to keep two companies
apart, or to try something without touching the first.

Instances on one machine still share your engine sign-ins. Both use the same Claude account, for example, unless you
[set up more accounts](accounts.md). If you only want to keep some work private, a [private board](private-boards.md) is lighter.

## Make a second instance

Pick a short name, and a port nothing else uses:

```bash
hundredfold create work --port 7780
```

```text
Workspace "Work" created and started.
  Home: /home/you/.hundredfold-work
  Port: 7780
```

That makes the home, starts the gateway and adds the instance to this machine's list. If the name or the port is taken, it says so
and makes nothing. Without `--port`, it takes the first free port from 7777 up.

Open `http://127.0.0.1:7780`. If the page asks for a code, get one with `hundredfold -i work pair`. A code only works on the
instance that made it. A short wizard then asks for a company name, a look and an engine.

You can do the same **in the app**. Press the name at the top of the sidebar, choose **Add workspace** and type a name. The app picks
the port and opens the new instance.

If `create` says that the instance did not become healthy, it was made but took too long to answer. Check it with
`hundredfold -i work status`.

> **With Tailscale:** if you share your default instance through Tailscale Serve, `create` shares the new one on your tailnet too, on
> its own port.

## Run commands on it

Put `-i` and the name before the command:

```bash
hundredfold -i work status
hundredfold -i work restart
hundredfold -i work skills list
```

Without `-i`, a command acts on `~/.hundredfold`. To use a home somewhere else, set `HUNDREDFOLD_HOME` to its full path instead.

## See every instance

```bash
hundredfold list
```

```text
  Name             Port     Status       Home
  hundredfold      7777     running      ~/.hundredfold
  hundredfold-work 7780     running      ~/.hundredfold-work
```

[`hundredfold backup run`](backups.md) and the switcher in the app use this list too.

## Correct the list by hand

You need this in two cases:

- **The instance was made with `hundredfold -i work setup`.** It runs normally but is not on the list, and `create` refuses a name
  whose home already exists.
- **A port is wrong.** The list doesn't follow a change to `gateway.port`, and it always starts with the default instance on 7777.
  The app uses the port in the list to open an instance.

1. Run `hundredfold list` once, so the file exists.
2. Open the file:

   | System | File |
   |---|---|
   | Linux | `~/.config/hundredfold/instances.json` |
   | macOS | `~/Library/Application Support/Hundredfold/instances.json` |

3. Correct the `port`, or add an entry to `instances` with the full path of the home:

   ```json
   {
     "name": "hundredfold-work",
     "displayName": "Work",
     "port": 7780,
     "home": "/home/you/.hundredfold-work",
     "createdAt": "2026-01-01T00:00:00.000Z"
   }
   ```

4. Check it with `hundredfold list`.

## Switch between them in the app

The name at the top of the sidebar opens **Workspaces**, which lists the instances on this machine. On a phone the list is under
**More**. Choose one that is **Online** to open it. Stopped ones are folded away under a count, such as **1 offline**. Choose one of
those to start it and open it.

The [desktop and phone apps](desktop-and-mobile.md) keep their own list, which can include gateways on other machines. Choose
**Add gateway** there to pair another one.

## Ports

Each instance needs its own port. Set it with `create --port`, or with `gateway.port` in that instance's
[`config.yaml`](configuration.md), and then restart.

If a port is taken, the gateway refuses to start and says whether another instance or another program has it:

```text
port 7780 is owned by another hundredfold instance "hundredfold-work" (HUNDREDFOLD_HOME=/home/you/.hundredfold-work); ...
```

> **`--take-port` stops whatever holds the port.** `start`, `stop` and `restart` accept it. Changing the port is nearly always what
> you want.

## Remove an instance

These commands work on instances in the list, and need the full name that `hundredfold list` shows. They never touch the default
instance.

| Command | What it does |
|---|---|
| `hundredfold remove hundredfold-work` | Takes it off the list and keeps its files. Stop it first |
| `hundredfold remove hundredfold-work --force` | Takes it off the list and **deletes its home without asking** |
| `hundredfold nuke hundredfold-work` | Stops it, asks you to type its name, then **deletes its home** |

Deleting a home deletes its chats, Todos, agents and settings for good. [Take a backup](backups.md) first.

## Limits

- An instance can't see another one's agents or give them work.
- In [Docker](docker.md), one container runs one instance.

## Related

- [Backups](backups.md)
- [Command line](cli.md)
- [Private boards](private-boards.md)
- [Desktop and phone apps](desktop-and-mobile.md)
