# Backups

`hundredfold backup` copies your instance into a dated folder, checks the copy, and can rebuild the instance from it. Run it every
night, and before anything risky.

A snapshot leaves out some things you may care about, including attached files and custom apps. Read
[what is in a snapshot](#what-is-in-a-snapshot) before you rely on it.

## Take a backup

```bash
hundredfold list          # the first time only
hundredfold backup run
```

```text
ok  hundredfold  1.4 MB
retention: removed 0, keeping 1.4 MB in /home/you/Backups/hundredfold-homes
```

`backup run` covers every instance that `hundredfold list` shows. On a new machine that list is empty until you have run
`hundredfold list` once, and `backup run` then saves nothing and reports no error. Look for an `ok` line for each instance.

You can run it while the gateway is working. Each instance gets one snapshot a day, in
`~/Backups/hundredfold-homes/<instance>/<date>`. A second run on the same day replaces the first. The date is in UTC.

| Option | What it does | Default |
|---|---|---|
| `--root <dir>` | Write the snapshots somewhere else, such as another disk | `~/Backups/hundredfold-homes` |
| `--retention-days <days>` | Delete snapshots older than this | `14` |
| `--max-total-gb <gb>` | Delete the oldest snapshots when all of them together pass this size | `20` |
| `--without-calendar-secrets` | Leave out the calendar's access to Google | included |
| `--json` | Print the result as JSON | off |

The newest snapshot of each instance is never deleted, whatever its age or size.

> **Treat a snapshot like a password.** It holds the tokens in `config.yaml`, the `secrets` folder and every chat. By default it
> also holds access to the Google calendars people have connected. Snapshots are not encrypted.

## What is in a snapshot

| Saved | Not saved |
|---|---|
| `config.yaml` | Files attached to chats and Todos, and uploads |
| Chats, Todos, calendars, people and boards (the database) | Custom apps (`apps`) and the files they write (`app-data`) |
| Agents (`org`) | `CLAUDE.md`, the instructions your main assistant reads |
| Skills | `board-walk.md`, the rules for [Auto-Dispatch](auto-dispatch.md) |
| Cron jobs and their run history | Paired browsers, and the WhatsApp login |
| Notes (`knowledge`) and `docs` | Engine sign-ins, and the engines' own copies of conversations |
| `secrets` | Logs |

Folders called `node_modules`, `.git`, `.venv`, `tmp` and `uploads` are skipped wherever they are.

To keep the rest, copy those files from the home as well:

```bash
cd ~/.hundredfold
tar -czf ~/Backups/hundredfold-extra.tar.gz CLAUDE.md board-walk.md apps app-data files attachments uploads
```

Leave out any name that doesn't exist in your home.

## Run it every night

Use your machine's own scheduler, so the backup runs even when the gateway is stopped. Find the full path of the command with
`which hundredfold`, then add a line with `crontab -e`:

```text
30 3 * * * /usr/local/bin/hundredfold backup run >> $HOME/hundredfold-backup.log 2>&1
```

The command exits with an error if any instance could not be saved. If cron can't find `node`, add a `PATH=` line above the job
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

**Anything newer than the snapshot is lost.** The restore deletes and replaces everything in the "Saved" column. It leaves
everything in the "Not saved" column as it is. A snapshot that fails its check is refused before anything is deleted.

### On a new machine

1. [Install Hundredfold](install.md), then install your engines and sign in to them.
2. Copy the snapshot over, and restore it with `--home ~/.hundredfold`. If a home is already there, stop it and add `--force`.
3. Unpack your extra files into `~/.hundredfold`, if you kept them.
4. Run `hundredfold setup`. It keeps what you restored and creates what is missing, such as a default `CLAUDE.md`.
5. Run `hundredfold start --daemon`, and [pair your browsers](sign-in.md) again.

## Related

- [Configuration](configuration.md)
- [Upgrade](upgrading.md)
- [Several instances](instances.md)
- [Google Calendar](calendar-google.md)
