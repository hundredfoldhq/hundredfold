# Backups

`hundredfold backup` copies your instance into a dated folder, checks the copy, and can rebuild the instance from it. Run it every
night, and before anything risky.

[What is in a snapshot](#what-is-in-a-snapshot) lists what is saved and what is not.

## Take a backup

```bash
hundredfold backup run
```

```text
ok  hundredfold  1.4 MB
retention: removed 0, keeping 1.4 MB in /home/you/Backups/hundredfold-homes
```

`backup run` covers every instance that `hundredfold list` shows, and always your default instance. With `-i`, it covers the
instance you name too. If there is nothing to save, it says why and exits with an error.

Each instance gets one of three results:

| Result | What it means | Exit code |
|---|---|---|
| `ok` | The snapshot is saved | `0` |
| `INCOMPLETE` | The snapshot is saved, but the files it names are missing from it or may be damaged. It can still be restored, though you may be asked to move a file aside first | `3` |
| `FAILED` | There is no snapshot | `1` |

If one instance fails and another is incomplete, the code is `1`.

You can run it while the gateway is working. Each instance gets one snapshot a day, in
`~/Backups/hundredfold-homes/<instance>/<date>`. A second run on the same day replaces the first. The date is in UTC.
An incomplete snapshot goes in `<date>-incomplete`, so it never replaces a complete one from the same day.

| Option | What it does | Default |
|---|---|---|
| `--root <dir>` | Write the snapshots somewhere else, such as another disk | `~/Backups/hundredfold-homes` |
| `--retention-days <days>` | Delete snapshots older than this | `14` |
| `--max-total-gb <gb>` | Delete the oldest snapshots when all of them together pass this size | `20` |
| `--without-calendar-secrets` | Leave out the calendar's access to Google | included |
| `--json` | Print the result as JSON | off |

The newest snapshot of each instance, and its newest complete one, are never deleted, whatever their age or size.

> **Treat a snapshot like a password.** It holds the tokens in `config.yaml`, the `secrets` folder and every chat. By default it
> also holds access to the Google calendars people have connected. Snapshots are not encrypted.

## What is in a snapshot

| Saved | Not saved |
|---|---|
| `config.yaml` and `secrets` | Paired browsers, and the WhatsApp login |
| Chats, Todos, calendars, people, boards and [memory](memory.md) (the database) | Engine sign-ins, and most engines' own copies of conversations |
| Agents, skills, notes, `docs` and cron jobs | Logs and caches |
| Files attached to chats and Todos, uploads, and the pictures and files in people's notes | Temporary files |
| Custom apps (`apps`) and their files (`app-data`) | Downloaded speech models |
| `CLAUDE.md`, and your Auto-Dispatch and scheduling rules | |
| Plugins, scripts and connector files | |

Folders called `node_modules`, `.git`, `.venv`, `tmp` and `__pycache__` are skipped, except among attached files and apps' data.
The run lists anything else in your home that it did not save.

## Run it every night

Use your machine's own scheduler, so the backup runs even when the gateway is stopped. Find the full path of the command with
`which hundredfold`, then add a line with `crontab -e`:

```text
30 3 * * * /usr/local/bin/hundredfold backup run >> $HOME/hundredfold-backup.log 2>&1
```

The command exits with an error if any instance was not saved in full. If cron can't find `node`, add a `PATH=` line above the job
that includes the folder `which node` prints.

Snapshots on the same disk don't survive losing the disk. Point `--root` at another one, or copy the folder elsewhere.

## Check a snapshot

```bash
hundredfold backup list
hundredfold backup verify ~/Backups/hundredfold-homes/hundredfold/2026-12-22
```

`verify` compares every file with the checksum taken when it was written. It prints `ok`, or `FAILED` with the file that changed.
If you moved the folder with `--root`, give `backup list` the same option.

## Restore

To look at an old snapshot, restore it into a new folder. Your running instance is not touched:

```bash
hundredfold backup restore ~/Backups/hundredfold-homes/hundredfold/2026-12-22 --home ~/hundredfold-old
```

To put your instance back to a snapshot:

1. Stop it: `hundredfold stop`.
2. Restore over it. `--force` is needed because the folder is not empty:

   ```bash
   hundredfold backup restore ~/Backups/hundredfold-homes/hundredfold/2026-12-22 --home ~/.hundredfold --force
   ```

3. Start it: `hundredfold start --daemon`.

**Newer chats, Todos and settings are lost.** The restore replaces `config.yaml`, `secrets`, chats and Todos, agents, skills,
notes, `docs` and cron jobs. Other saved files are written over, and ones added since stay.

A snapshot holds a linked `secrets` or `config.yaml` as the link alone. Restore one taken before you made the link, and the
link is replaced, while what it pointed at stays where it was. The restore names it and says whether file reads still refuse
it. They do for an old folder that the restore could mark. They no longer do for a single file, such as your old `config.yaml`,
or for a folder that can't be reached, can't be written to or holds your home. Nor for one that is empty: if a disk belongs there,
mount it and delete the old keys, or move them somewhere safe.

A snapshot doesn't hold the data on your mem0 server. After a restore, run `hundredfold memory reindex` if you use
[memory](memory.md). On a second machine, read [what to do before you start a copy](memory.md#before-you-turn-it-on).

A restore needs free space for the unpacked snapshot. A snapshot that fails its check is refused before anything is changed, and
a restore that fails leaves the home as it was. Older versions of Hundredfold can't restore a snapshot that is incomplete or
holds an app's database.

### On a new machine

1. [Install Hundredfold](install.md), then install your engines and sign in to them.
2. Copy the snapshot over, and restore it with `--home ~/.hundredfold`. If a home is already there, stop it and add `--force`.
3. Run `hundredfold setup`. It keeps what you restored and creates what is missing, such as a default `CLAUDE.md`.
4. Run `hundredfold start --daemon`, and [pair your browsers](sign-in.md) again.

## Related

- [Configuration](configuration.md)
- [Upgrade](upgrading.md)
- [Several instances](instances.md)
- [Google Calendar](calendar-google.md)
- [Memory](memory.md)
