# Several instances

An instance is one Hundredfold home with its own gateway, port, agents, chats and Todos. Run a second one to keep two companies
apart, or to try something without touching the first.

Instances on one machine still share your engine sign-ins. Both use the same Claude account, for example, unless you
[set up more accounts](accounts.md). If you only want to keep some work private, a [private board](private-boards.md) is lighter.

## Make a second instance

Pick a short name and a port nothing else uses:

```bash
hundredfold -i work setup --port 7780
hundredfold -i work start --daemon
```

This makes the home `~/.hundredfold-work`. In a terminal, `setup` asks for a company name, a name for the assistant and an engine.

Open `http://127.0.0.1:7780`. If the page asks for a code, get one with `hundredfold -i work pair`. A code only works on the
instance that made it.

`-i` goes before the command:

```bash
hundredfold -i work status
hundredfold -i work restart
hundredfold -i work skills list
```

Without `-i`, a command acts on `~/.hundredfold`. To use a home somewhere else, set `HUNDREDFOLD_HOME` to its full path instead.

## Add it to the list

An instance made with `setup` runs normally, but it is not on this machine's list of instances. `hundredfold list`,
[`hundredfold backup run`](backups.md) and the switcher in the app all use that list.

1. Run `hundredfold list` once, so the file exists.
2. Open the file:

   | System | File |
   |---|---|
   | Linux | `~/.config/hundredfold/instances.json` |
   | macOS | `~/Library/Application Support/Hundredfold/instances.json` |

3. Add an entry to `instances`, with the full path of the home:

   ```json
   {
     "name": "hundredfold-work",
     "displayName": "Work",
     "port": 7780,
     "home": "/home/you/.hundredfold-work",
     "createdAt": "2026-01-01T00:00:00.000Z"
   }
   ```

4. Check it with `hundredfold list`:

   ```text
     Name             Port     Status       Home
     hundredfold      7777     running      ~/.hundredfold
     hundredfold-work 7780     running      ~/.hundredfold-work
   ```

The app uses this port to open the instance. If you change the port in `config.yaml`, change it here too.

## Switch between them in the app

The name at the top of the sidebar opens **Workspaces**, which lists the instances on this machine. On a phone the list is under
**More**. Choose one that is **Online** to open it. Stopped ones are folded away under a count, such as **1 offline**.

The [desktop and phone apps](desktop-and-mobile.md) keep their own list, which can include gateways on other machines. Choose
**Add gateway** there to pair another one.

## Ports

Each instance needs its own port. Set it with `setup --port`, or with `gateway.port` in that instance's
[`config.yaml`](configuration.md), and then restart.

If a port is taken, the gateway refuses to start and tells you which home owns it:

```text
port 7780 is owned by another hundredfold instance (HUNDREDFOLD_HOME=/home/you/.hundredfold-work); give this instance its own port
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
