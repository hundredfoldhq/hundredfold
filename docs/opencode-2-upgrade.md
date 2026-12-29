# Upgrade to OpenCode 2

This page moves a machine from opencode 1.x to OpenCode 2, and back if you need to. Hundredfold works with both, needs no change
to its settings, and can use different versions on different machines. Upgrade one at a time.

New to opencode? Install OpenCode 2 directly, as in [opencode](engines-opencode.md#install-and-sign-in).

## What changes

- **Plugins** written for 1.x don't load. opencode still starts without them.
- **Sign-ins and chats** carry over the first time OpenCode 2 starts.
- **Your `opencode.json`** still works.
- **Model fallback** inside opencode is replaced by Hundredfold's [fallback chains](fallback-chains.md).

## Upgrade a machine

Run these as the user who runs opencode there. The steps are for opencode's own installer, which puts the program in
`~/.opencode/bin`.

1. Wait until no opencode chat is running, then stop the gateway with `hundredfold stop`.

2. Back up the program, its settings and its data. Skip a file you don't have.

   ```bash
   B=~/opencode-1x-backup
   mkdir -p "$B"
   cp -p ~/.opencode/bin/opencode "$B/opencode"
   cp -a ~/.config/opencode "$B/config"
   cp -a ~/.local/share/opencode "$B/data"
   ```

3. If you switched models with an opencode plugin such as `opencode-rate-limit`, turn its settings into a fallback chain. Run this
   on the gateway's machine:

   ```bash
   hundredfold fallback migrate-opencode            # shows the chain
   hundredfold fallback migrate-opencode --write    # adds it to config.yaml
   ```

   Then remove the plugin from the `plugin` list in `~/.config/opencode/opencode.json` or `opencode.jsonc`.

4. Install OpenCode 2. This replaces the 1.x program.

   ```bash
   curl -fsSL https://opencode.ai/v2/install | bash
   opencode --version
   ```

   If you installed 1.x with npm, remove it first with `npm uninstall -g opencode-ai`.

5. Check your sign-ins and models:

   ```bash
   opencode auth list
   opencode models --standalone
   ```

   If a provider is missing, run `opencode auth login`.

6. Start the gateway with `hundredfold start`. After upgrading another machine, run `hundredfold restart` on the gateway, so that
   it sees the new version.

## Check it works

- Send a message to an agent that uses opencode on that machine.
- Ask it to read one of its Todos. This shows that the company tools are connected.
- In [server mode](engines-opencode.md#server-mode-and-the-cli-view), open the chat's CLI view.
- Run `hundredfold doctor`. It reports any model fallback plugin that is left.

## Go back to 1.x

1. Stop the gateway with `hundredfold stop`, then stop OpenCode 2's background program with `opencode service stop`.
2. Put the old program and settings back:

   ```bash
   B=~/opencode-1x-backup
   cp -p "$B/opencode" ~/.opencode/bin/opencode
   cp -a "$B/config/." ~/.config/opencode/
   ```

3. Start the gateway with `hundredfold start`.

Go back soon, or not at all. The two versions keep separate copies of each chat from the upgrade on:

- opencode 1.x doesn't see turns made under OpenCode 2. A chat started under OpenCode 2 begins a new opencode conversation, with
  the chat's text to go on.
- If you upgrade again later, OpenCode 2 doesn't see what was added under 1.x in between.

Restore the `data` backup only if 1.x doesn't start without it. It puts every opencode chat back to where it was at the upgrade.

## Related

- [opencode](engines-opencode.md)
- [Fallback chains](fallback-chains.md)
- [Run an agent on another machine](remote-execution.md)
- For contributors: [how it works](internals/opencode-2-upgrade.md)
