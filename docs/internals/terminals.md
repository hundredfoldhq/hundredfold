Contributor notes. For how to use this, see [Terminals](../terminals.md).

# Terminals

A terminal is a login shell on the gateway or on another machine. The web UI
calls them **consoles**: they have their own rail item and sidebar, and each
opens as a tab in the same strip as the chats. The API and configuration keep
the word "terminal" (`/api/terminals`, the `terminal:` block).

## Opening one

The rail's **Consoles** item, just below **Chat**, shows the consoles sidebar in
place of the chat list. Picking it changes only the sidebar: the open tabs,
their order and the one in front stay as they were, and **Chat** brings the chat
list back the same way. The chat list itself lists chats only. While Consoles is
showing, the rail's top button and the toggle-chat-list shortcuts (⌘\, ⌘⌥S)
fold and unfold the consoles list.

The consoles sidebar has:

- **New console**, a menu of every machine the gateway can open a shell on. The
  new console opens as a tab in the focused pane, or, from the menu's second
  group, beside the current chat.
- A search over the consoles' names and hosts.
- Pinned consoles first, in a **Pinned** section.
- The other consoles, in one section per host (the gateway's host order, then any
  host it no longer lists), most recent first. Each row shows how the shell was
  started and, once a view has attached to it since the page loaded, its state:
  **Running**, **Connecting** or **Exit _code_**.

Picking a console opens its tab, or shows it where it is already open; a console
also drags into the panes like a chat. Rename, pin and delete are on the
console's session menu in its pane, as for a chat, because a console is a session (`engine` and `source` are both
`terminal`). A console never runs an agent turn: a message sent to it is refused
with 409, and it has no composer.

A console tab is all terminal. Its details are in the tab's context sidebar,
on the right where a chat's context is, with the same toggle: it folds to a
slim strip and stays as you left it for that console, and a narrow pane opens
it over the terminal rather than beside it. The **Console** section holds its state, the directory
the shell starts in (the host's `cwd`, else home; if that directory is missing
the shell stays in home, and the shell's current directory is not tracked), the
command that started it (a login shell, or `ssh` to the
host), its host, who started it (you, or the name an auth proxy forwards) and,
when the session has a parent, the linked chat, which opens that chat's tab.

On a desktop the terminal is a real terminal: click it, type, paste, scroll,
select and copy (Ctrl/Cmd+C with a selection, Ctrl+Shift+C/V). The viewer
that has focus answers the programs' terminal queries (cursor position,
colours), so `vim`, `less` and friends work.

A phone has no rail: **More → Consoles** shows the consoles list (New console,
search, the same sections) in place of the chat list, and the bar's **Chat**
brings the chats back. A console fills the screen under the header and tab
strip; the header's **‹ Consoles** goes back to the consoles list. Below it are its
output (display-only, swipe to scroll), a context line naming its host and
state, which opens its details as a sheet from the bottom as a chat's context
line does, a command line and a key row of Esc, Tab, Ctrl, ↑, ↓ and ^C. Ctrl stays down for the next key only,
whether that key is in the row or typed on the phone's keyboard. A wider touch
device keeps the display-only terminal with a command line, a `^C` button and
the key bar below it.

The shell outlives its viewers. Closing the pane or reloading the page leaves
it running; reopening shows the last screen and reattaches. It ends when it
exits, when its session is deleted, or when the gateway stops. An exited shell
stays exited — reloading, resizing or opening it elsewhere shows the exit and
**Restart terminal**, and nothing respawns it (or re-runs its ssh login) until
you press that. After a gateway restart the shell is gone; opening the terminal
starts a new one.

## Hosts

Nothing is hardcoded. The host list comes from the instance's configuration:

1. **The gateway itself**, labelled with its hostname.
2. **Every `terminal.hosts` entry** (below).
3. **Every distinct `remoteHost` the org's agents run on**, reached with the
   same `ssh` destination the agents use, starting in `remote.root`. A
   configured host with the same destination replaces the derived one.

**On by default on every install**, including one that requires auth — no
config step after an upgrade. `terminal.enabled: false` turns the feature off:
`GET /api/terminals/hosts` then answers `enabled: false` with a
`disabledReason`, creating one returns 409, and the consoles sidebar shows that
reason instead of a list.

```yaml
terminal:
  enabled: true            # the default; false turns terminals off
  employeeHosts: true      # offer agents' remoteHosts (3)
  localLabel: Pi           # label for the gateway; default its hostname
  shell: /bin/zsh          # local shell; default $SHELL, else /bin/sh
  maxLive: 16              # live shells at once, across every host
  hosts:
    - id: build            # stored on each terminal session
      label: Build host
      host: 10.0.0.5  # hostname, address or ~/.ssh/config alias
      user: builder          # optional; ssh's own resolution otherwise
      cwd: /srv/agents  # optional absolute start directory
```

A host whose `host`/`user` could reach ssh's option parser (a leading `-`, odd
characters) or whose `cwd` is not absolute is refused and reported in
`GET /api/terminals/hosts` → `problems`, as is a `hosts` that is not a list.
Derived hosts get the id `ssh:<destination>`. A terminal whose host is later removed
or disabled refuses to start rather than opening somewhere else.

Remote shells are `ssh -tt` sessions for a human, so unlike agent spawns they
are not `BatchMode`: ssh may ask to trust a new host key or for a password, and
you answer in the terminal. `EscapeChar=none` stops a pasted `~.` dropping the
connection. The start-directory step runs under `/bin/sh` whatever the remote
login shell is (fish and nu cannot parse it), then execs your `$SHELL -l`. A sleeping host is not woken; ssh's own error is shown and
**Restart terminal** tries again.

## Security

- Operator-only. `GET /api/terminals/hosts`, `POST /api/terminals` and the
  `/ws/pty/:id` upgrade all refuse agent sessions and unidentified tool calls.
- A terminal's `/ws/pty` upgrade from a browser must come from the gateway's
  own origin (the `Origin` host must equal `Host` or `X-Forwarded-Host`), so a
  sibling subdomain behind the same tunnel cannot ride the auth cookie into a
  shell. The live event stream `/ws` and apps' shared-data sockets have the same
  rule; see the reverse-proxy note under Configuration in the README.
- On by default; `terminal.enabled: false` is the off switch for an install
  that should never offer a browser shell.
- The shell gets a login's environment only (`HOME`, `USER`, `PATH`, `LANG`,
  `LC_*`, `SSH_AUTH_SOCK`, …). The gateway's own environment, which holds every
  credential loaded from `secrets/` and session identity variables, is not
  passed through.
- The terminal's screen is kept in gateway memory only — never under the
  instance home, where agents could read it — and is dropped when the session
  is deleted.
- `/stop` and `/reset` refuse a terminal (409); it has no turn. Delete ends it.

## API

| Call | Does |
|---|---|
| `GET /api/terminals/hosts` | `{ enabled, hosts: [{ id, label, kind, detail, destination, cwd }], problems }` |
| `POST /api/terminals { hostId }` | Creates the terminal session (201). The shell starts when a viewer attaches to `/ws/pty/:id`. |
| `DELETE /api/sessions/:id` | Ends the shell and deletes the session. |
