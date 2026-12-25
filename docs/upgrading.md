# Upgrade

An upgrade replaces the program and keeps your home folder, with your chats, Todos, agents and settings.

If your release still used the product's old name, read [From a release with the old name](#from-a-release-with-the-old-name)
first.

> **Plugins no longer load, and the first start deletes the data they stored.** Take a [backup](backups.md) first. See
> [Plugins](#plugins).

## Upgrade to a new version

1. [Take a backup](backups.md):

   ```bash
   hundredfold backup run
   ```

2. Update the package the way you installed it. See [Install](install.md). For Docker, see [Upgrade](docker.md#upgrade) there.
3. Restart, and check the version:

   ```bash
   hundredfold restart
   hundredfold --version
   hundredfold status
   ```

4. Reload any open browser tabs.

Work that was running when you restarted carries on by itself. To leave it stopped instead, set
`gateway.resumeInterruptedSessions: false`.

## What an upgrade changes

It updates the [skills that come with Hundredfold](skills.md#skills-that-come-with-hundredfold). They are read-only in the app. If you had
edited one, your edit is replaced, as it is at every restart, and a copy goes to `.migration-backups` in your home. To change what a shipped skill does,
open it on the **Skills** page and press **Make a copy**.

It leaves these as they are: skills you wrote, your agents, `CLAUDE.md`, `docs`, `knowledge`, `board-walk.md`, and the settings in
`config.yaml`.

`hundredfold migrate` does the same update on demand and lists what changed.

## Changes to check

These can affect an instance that ran an earlier version.

**Before you upgrade:**

- **The browser tool is off unless `mcp.browser` is written.** An `mcp:` section used to be enough. If your agents use the browser,
  [turn it on](mcp-servers.md#give-agents-a-browser).

**After you upgrade:**

- **[Auto-Dispatch](auto-dispatch.md) on a Claude plan with no five-hour limit:** an existing `board-walk.md` keeps its old
  **Dispatch** section, which never starts work on such a plan. If you haven't edited that section, delete it and the built-in one
  applies. If you have, change its **Hold, never guess** paragraph so that a missing five-hour window is not a reason to hold.
- **[Sign-in](sign-in.md) is on unless `config.yaml` turns it off.** On a gateway that only this machine can reach, with no
  `gateway.authRequired` line, each browser now has to pair once: run `hundredfold pair`. Reload open tabs. Your own scripts that
  call the API without a token are refused.
- **[Slack](connector-slack.md)** no longer answers replies in threads it is not part of. Mention it once in a thread.
- **[Connectors](connectors.md):** instances that share an `id`, or have none, and hold different tokens can't be edited in
  Settings. Remove them and add them again, each with its own `id`. Clearing an allow list in Settings is now saved, and for Slack,
  Telegram and Discord an empty list lets anyone message the bot. **Share Session in Channel** is gone. It did nothing.
- **[Backups](backups.md)** hold more, so they are larger and fewer days may fit under the size limit. `backup run` can now exit
  with code `3` for a snapshot with files missing.
- **[Attention](needs-you.md)** now lists blocked Todos that already have an unanswered `@operator` tag.
- **[Fallback models](fallback-chains.md#carry-a-model-across):** a Claude chat that moves to another Claude account keeps its
  model unless the map of its own account changes it. A move to another engine, a new chat that starts on one included,
  reads the `fallbackModelMap` under `engines.<name>` for the chat's own engine, so maps on two engines no longer apply one
  after another.
- **[Board members' agents](private-boards.md#let-a-board-member-have-agents)** saved with a short Claude name such as `sonnet` run
  as a model you ticked, or are refused if none matches.
- **The app says sub-Todo and auto-dispatch.** API fields, config keys and command-line options keep their names. A script that
  matches the old message text needs changing.
- **Todo pages** show [links to other Todos](todo-page.md#link-it-to-other-todos).
- **Agents** show the `emoji` in their file, unless you picked another in the app.
- **A [remote host](remote-execution.md)** gets this gateway's own build. The message in the chat gives the commands.
- **Commands with `--json`** print log lines to stderr.
- **Settings** keeps the comments in `config.yaml`. **Portal Subtitle** is gone, and `gateway.streaming` is ignored.
- **An unquoted date in `config.yaml`**, such as `2023-06-01`, is read as the text you wrote.

## Go back

Install the older version the way you installed this one, and restart. If it doesn't start, or data looks wrong,
[restore the backup](backups.md#restore) you took before the upgrade.

## From a release with the old name

The product had a different name in earlier releases. The new version finds the old home and moves it, so you don't copy anything
by hand. Commands and variables with the old name keep working for now, and print a reminder.

1. Stop the gateway, and take a backup with the old version.
2. Remove the old package, then [install the new one](install.md). Installing over the old one can stop with an `EEXIST` error.
3. Run `hundredfold doctor`. It says what it found and what will happen, and changes nothing.
4. Run `hundredfold start --daemon`. The first start takes its own snapshot, renames the home to `~/.hundredfold`, and leaves a link
   at the old path. On a large home this takes a while and prints nothing.
5. Open the app and check your chats.

Agents still know the built-in tools by their old name at this point, and everything works. To finish the change, stop the gateway
and run:

```bash
hundredfold doctor --rename           # lists what would change
hundredfold doctor --rename --apply   # changes it
```

This updates your skills, cron prompts, agents and permission lists. It takes a snapshot first, and keeps a copy of each file it
edits in `.migration-backups`.

### If the home does not move

`hundredfold doctor` gives the reason. The usual ones:

| Reason | What to do |
|---|---|
| A gateway is still running there | Stop it, and start again |
| Both the old and the new folder exist | Nothing is touched. Decide which one holds your data, and move the other one away |
| The home is a mounted folder | It stays where it is, and works from there |
| The disk might not have room for the snapshot | Free the space the message asks for, and start again. Until then the home works from where it is |

### Docker

The volumes have new names, so the first start would create empty ones beside your data. Copy the old volumes across first:

1. Stop the old containers with `docker compose down`. Don't add `-v`, which deletes the volumes.
2. Find the old names with `docker volume ls`.
3. In the new version's folder, create the new volumes with `docker compose create`.
4. Copy each one:

   ```bash
   docker run --rm -v <old volume>:/from -v hundredfold_hundredfold-home:/to alpine sh -c 'cp -a /from/. /to/'
   ```

   Repeat for `hundredfold_hundredfold-claude` and `hundredfold_hundredfold-codex`.
5. Start it with `docker compose up -d`.

### Desktop and phone apps

They install as new apps beside the old ones. Add your gateways again in the new app, then delete the old one.

### Plugins

[Custom apps](apps.md) replace plugins, and plugins no longer load. The first start removes the `plugins` section from
`config.yaml` and **deletes the data plugins had stored**. The backup from step 1 is the only copy. The `plugins` folder stays on
disk, so you can use it as a guide when you write the app.

### Undo the move

Going back to the old version after the home has moved takes several manual steps. They are in the
[contributor notes](internals/upgrading.md#rolling-back).

## From the upstream project

Hundredfold is a fork of an MIT-licensed project, which these docs call upstream. [NOTICE](../NOTICE) names it and gives the credit.
Upstream marked itself as not maintained on 13 November 2026, at version 0.33.4.

An upstream home has the old name, so move it with the steps in [From a release with the old name](#from-a-release-with-the-old-name).
We have not tested a move from upstream's last version, so keep the backup until you have checked your data.

Three things in upstream are not in Hundredfold:

| Gone | What to use |
|---|---|
| Workflows | [Board hooks](board-hooks.md) and [cron jobs](cron.md) do part of what they did. A workflow can't be imported |
| The Talk voice assistant | [Voice mode](voice.md), in any chat |
| Plugins | [Custom apps](apps.md). Rewrite the plugin as an app, and see [Plugins](#plugins) for what happens to its data |

## Related

- [Backups](backups.md)
- [Install and first run](install.md)
- [Command line](cli.md)
- For contributors: [how it works](internals/upgrading.md)
