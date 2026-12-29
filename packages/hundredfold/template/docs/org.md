# Organization

{{portalName}} supports an organizational structure with agent personas, departments, ranks, Todos, and inter-agent sessions.

## Agent Personas

Agent files live at `~/.hundredfold/org/<department>/<name>.yaml`.

```yaml
name: alice
displayName: Alice
department: engineering
rank: senior
engine: claude
model: opus
persona: |
  You are Alice, a senior engineer focused on backend systems.
  You write clean, well-tested code and prefer simple solutions.
  You review PRs thoroughly and flag potential performance issues.
```

### Fields

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | Unique identifier (lowercase, no spaces) |
| `displayName` | string | no | Human-readable name (default: `name`) |
| `department` | string | no | Department directory name (default: the directory the file sits in) |
| `rank` | string | no | One of: executive, manager, senior, employee (default: `employee`) |
| `engine` | string | no | One of: claude, codex, antigravity, grok, pi, hermes, opencode, musecode (default: `claude`) |
| `model` | string | no | Engine-compatible model override (default: `sonnet` on `claude`, the engine's configured model on any other) |
| `persona` | string | yes | System prompt defining personality and behavior (required for a new agent; a file that only tunes a built-in system agent may omit it) |
| `reportsTo` | string or list | no | Who this agent reports to; unset means the highest-ranked agent in its department who ranks above it (the first by `name` if several do). With none, it has no manager in the org tree and is told it reports to {{portalName}}, even when another agent is the executive: name that agent here to put it under them |
| `effortLevel` | string | no | Default effort level for sessions assigned to this agent |
| `alwaysNotify` | boolean | no | Notify the parent session when this agent's child session completes (default `true`) |
| `emoji` | string | no | The agent's icon wherever the app shows it, until the operator picks another in the app |
| `cliFlags` | string list | no | Extra CLI flags passed to the engine |
| `mcp` | boolean or string list | no | MCP servers this agent uses: `true` all, `false` none, or a list of server ids |
| `hundredfoldMcp` | boolean | no | Force the built-in `hundredfold` company toolset on or off for this agent (see `mcp.md`) |
| `remoteHost` | string | no | Run this agent's sessions over SSH on this host (engines `claude`, `pi`, `opencode`, `musecode` only) |
| `remoteUser` | string | no | SSH user on `remoteHost` (default: ssh's own resolution) |
| `remoteCwd` | string | no | Absolute working directory on the remote host, required when `remoteHost` is set; must sit under `remote.root` in `config.yaml` |
| `remoteClaudeConfigDir` | string | no | Absolute path used as `CLAUDE_CONFIG_DIR` for this agent's sessions on the remote host |
| `fallback` | list | no | This agent's fallback chain, overriding its account's and its engine's: `{engine, profile?, model?}` mappings tried in order when its own target cannot serve a turn. Unset inherits; `[]` means no fallback. A chain that is invalid is ignored (the agent inherits) and logged at load |
| `claudeConfigDir` | string | no | Absolute path of the Claude Code profile this agent's **local** sessions run on (see "Claude profiles" below). Not allowed with `remoteHost` |
| `closeTodos` | boolean | no | Lets this agent move a Todo to `done`, with a reason (default `false`; see "Closing Todos" below). Only a literal `true` grants it. YAML only |

The `remote*` fields need a `remote` block in `config.yaml`. A bad remote target is refused at load: that one agent is skipped and the rest of the org still loads.

### Claude profiles

By default every local Claude session runs on the gateway's own Claude Code login. `claudeConfigDir` puts one agent on another login, for example a friend's account that the friend lets you use for their side project.

1. Sign the profile in once, on the gateway's machine: run `CLAUDE_CONFIG_DIR=/Users/<you>/.claude-friend claude`, then `/login`. On macOS the login is kept in its own Keychain item, so it does not replace yours.
2. Set the same path on the employee: `claudeConfigDir: /Users/<you>/.claude-friend`. Write it exactly as you signed it in. Claude Code names the login after the exact string, so `/Users/<you>/.claude-friend/` with a trailing slash is a different login. The gateway removes a trailing slash and any `.` or `..` segments when it loads the file, so sign in with that form.

The path must be absolute, must not start with `~`, must not lie inside the instance home, and must not be the gateway's own profile. A bad value skips that one agent at load, as a bad remote target does. The field is YAML-only. The org chart shows a profile badge on the agent, and the agent panel shows the path read-only.

Before each turn the gateway checks that the profile exists and is signed in, by the Keychain item's name on macOS or by `<profile>/.credentials.json` elsewhere. It never reads the secret. If the check fails, the turn is refused with the command that signs the profile in.

**What goes to that account.** Every prompt, tool output and file read in the agent's sessions goes to the profile's account. That includes the company context every unscoped session loads: this instance's `CLAUDE.md`, every skill and `knowledge/state.md`. A profile is independent of the agent's department, and setting one does not limit what the agent can reach. The profile's own user-level skills, plugins, settings and claude.ai connectors also load. The gateway carries three of your own settings into those sessions, because the profile cannot read them: `attribution`, your `PreToolUse` hooks and `skipDangerousModePermissionPrompt`.

**Limits.** Each profile is its own account. Its usage limit and its login failures hold back only its own sessions, and yours hold back only yours. The Engines page shows it as its own card, and the board walk judges it on its own (see "Claude accounts"). A profile's session has no fallback unless the profile is declared under `engines.claude.accounts` with a chain of its own: otherwise, when it hits its limit, it waits for its own reset, whatever `engines.claude.fallback` says.

Two agents may share one profile, and then they share its limits. `remoteClaudeConfigDir` is the remote equivalent, and the remote agent keeps the engine fallback chain. A remote profile is carried only `attribution` and a true `skipDangerousModePermissionPrompt`, not your `PreToolUse` hooks, whose commands name files on this host: put a guard the remote session needs in that profile's own `settings.json` on the remote host.

### Claude accounts

An account is an engine plus the login it runs as. Claude has one per login:

| Account | Key | Who runs on it |
| --- | --- | --- |
| The gateway's own profile | `claude` | Every local agent without `claudeConfigDir` |
| A local named profile | `claude:<key>`, `<key>` the first 8 hex of sha256 of the path | Agents with that `claudeConfigDir` |
| A remote host's login | `claude@<user>@<host>`, or `claude@<host>` with no `remoteUser`; plus `:<key>` for a named remote profile | Remote agents on that host, user and profile |

Usage limits, engine health, the usage history and the rate-limit backoff are kept per account, so one account at its limit holds back only its own sessions. Departments play no part: two departments on one account share its limits.

**The Engines page** shows one card per account, grouped by engine, the default first; each extra card names its agents. A local profile is read by asking the Claude CLI under its own `CLAUDE_CONFIG_DIR`, never with `$CLAUDE_CODE_OAUTH_TOKEN`. A remote login is read the same way over SSH, only while its host is awake (it is never woken to be read): the host's own CLI reports the usage, so no token is read on the host or reaches the gateway. The gateway never touches a token; the CLI it starts refreshes its own login when it needs to, so an idle account still reads. An account whose CLI is signed out shows "no live reading", and a host that is asleep shows its last reading and its age. With one account the page is as before. The Auto-Dispatch usage card gains an account switcher.

**The board walk** judges each account on its own: see `board-walk.md`, "Dispatch". A Todo runs on its assignee's account. A start on an account recorded at its limit is refused by the gateway, and the Dispatcher is told which accounts are spent when it routes an unassigned Todo.

**Fallback chains per account.** Declare an account in `config.yaml` to give it a chain of its own, as if it were its own Claude installation:

```yaml
engines:
  claude:
    fallback: [codex]              # the default account's chain, unchanged
    accounts:
      friend:
        configDir: /Users/<you>/.claude-friend
        fallback: []               # wait for its own reset
      work2:
        configDir: /Users/<you>/.claude-work2
        fallback: [claude, codex]  # the default account, then codex
        fallbackModelMap: {}
```

- An agent's `claudeConfigDir` matches a declared account by its path. The name labels the account's card. The name is only an alias: renaming it keeps the account's history and limits.
- A chain entry is an engine, `claude` (the default account) or `claude:<name>`. Unknown names and an account naming itself are refused; cycles are allowed.
- A substitute on another account runs on that account's profile, as a fresh session with the recent history in its prompt (a transcript cannot be resumed across profiles). Further turns inside the limit's window stay on it and resume its thread; after the window the session goes back to its own account and thread.
- If the substitute is limited too, the session moves on to the next one, but what it goes back to does not change: when the first limit's window ends it returns to the engine, account, thread and model it had before the first swap, and a Claude thread is caught up on everything since then. This holds for an engine chain as well (claude → codex, then codex limited → pi returns to claude).
- **Naming `claude:<name>` in `engines.claude.fallback` moves the default account's sessions onto that account when yours is limited, company sessions included**, with everything they load. Only do that with an account that may see your company's context.
- An undeclared profile, or a declared one with no `fallback`, has none. A board walk turn never changes engine or account.

**Remote accounts.** A remote agent can fall back to another Claude login on its own host. Declare that login with `remoteHost` (and `remoteUser` when the agent names one); its `configDir` is then a profile directory on that host, not on this machine:

```yaml
engines:
  claude:
    accounts:
      spare:
        remoteHost: build-host
        remoteUser: me                # optional, as on an agent
        configDir: /home/me/.claude-b
```

```yaml
# an agent on build-host, signed in as me
remoteHost: build-host
remoteUser: me
fallback:
  - { engine: claude, profile: spare }
  - { engine: opencode, model: openrouter/x }
```

- A remote account matches the agents on **the same `user@host`** (with no `remoteUser`, the bare host). A remote agent takes only a remote account declared on its own `user@host`; a local agent takes none, and a remote agent takes no local profile. Anything else is refused when the agent loads, and a chain that names it at runtime passes it over as `remote`.
- It has no chain of its own (`fallback` and `fallbackModelMap` on it are refused): the chain is written on the agents that use it. `configDir` must be an absolute path on the host (no `~`), and two accounts may not name one directory of one `user@host`.
- Its key is the one a remote agent on that directory has (`claude@<user>@<host>:<key>`), so its health, limits, usage history and thread are the same whether the account is reached by a chain or run as an agent's own. The Engines page lists it as a remote card, read over SSH, before anyone has run on it.
- A session moved onto it runs there on its own thread, with the recent history in the prompt, and goes back to its own account and thread when the window ends.
- A department-scoped agent on a remote host can use it too: a scoped session falls back only to Claude accounts and to opencode (see "A scoped agent on opencode" below), and this is one.

## Departments

Each department is a directory under `~/.hundredfold/org/` containing:

```
~/.hundredfold/org/engineering/
  department.yaml     # Department metadata
  alice.yaml          # Agent persona
  bob.yaml            # Agent persona
```

### department.yaml

```yaml
name: engineering
displayName: Engineering
description: Builds and maintains the product codebase.
```

`name` must be the directory's name (leave it out and the directory's is used). The file may also say how far the department confines its people:

```yaml
name: side-project
displayName: Side project
description: A friend's side project
scope: scoped              # open (the default, also when absent) | scoped | dedicated
workdirs:                  # scoped and dedicated departments only
  - ~/Projects/side-project
skills: [review]           # company skills copied into a scoped session's directory; [] or absent = none
mcp: [search]              # instance MCP servers a scoped session gets beside hundredfold; [] or absent = none
sharedNotes: [knowledge/shared/glossary.md]   # paths under knowledge/ or docs/ that the department may read
instructions: department   # department | department+company: add the company CLAUDE.md to the department's own
```

| `scope` | Its agents | Everyone else |
|---|---|---|
| `open` | Unrestricted: how every department behaves with no `department.yaml` | Unrestricted |
| `scoped` | Confined to the department | May read, comment on and hold its Todos |
| `dedicated` | Confined to the department | May read and comment, but not hold its Todos |

`workdirs`, `skills`, `mcp`, `sharedNotes` and `instructions` are read only when the scope is not `open`. A working directory must sit inside a git work tree whose top is neither your home directory nor above it, and must not be, contain or lie inside the instance home, `~/.claude`, the gateway's own Claude profile (`CLAUDE_CONFIG_DIR`), any agent's Claude profile (`claudeConfigDir`), `~/.ssh`, `~/.config`, `~/.aws`, `~/.gnupg` or `~/Library`.

**Who holds a Todo.** A Todo's department is its root's: a sub-Todo is in whatever department its top-level Todo is in.

- A scoped agent (one in a `scoped` or `dedicated` department) holds only its own department's Todos.
- Anyone else holds Todos in any department that is not `dedicated`; a `dedicated` department's Todos are held only by its members.
- `@operator` holds anything.

Every way of setting an assignee checks this (assigning, delegating, the metadata pen, creates from apps and cron), and so does starting work: the Dispatcher, the board walk and a session linked to a Todo refuse a holder the rules do not allow. Assigning never moves a Todo across a scoped or dedicated department's boundary, in either direction. A sub-Todo shares its root's department whenever either is scoped or dedicated; moving a top-level Todo across such a boundary moves the sub-Todos that share its department with it, and is refused, naming them, while a sub-Todo sits in some other department: move those into the top-level Todo's department first. An agent in a scoped or dedicated department must have the department's directory, its immediate directory and its `department` field all agree, or the agent is refused at load and the log says why; move such an agent by moving its file.

**Changes that would strand a holder are refused** and the refusal names each Todo and its holder: making a department `dedicated` while someone outside it holds one of its Todos, scoping a department whose members hold Todos elsewhere, moving a Todo where its holder may not follow, or moving an agent away from Todos it holds. Reassign them first. Scoping a department is also refused, naming them, while one of its members uses another engine than `claude` or `opencode`, or runs on a remote host with a `remoteCwd` over the mount or the department stage directories there, since the scan would otherwise drop that member from the roster. A hand edit to the YAML is not refused; the org scan logs the holdings it leaves outside the rules, and nothing starts on them.

**What a scoped agent can reach.** A session of a scoped agent is bound to its department when it is created, and the gateway holds every request it makes through the hundredfold tools to that department:

- Todos: lists and searches show only the department's; any other Todo answers exactly as an unknown one does; creates land in the department; relations to Todos outside it show only as a count. Wherever an answer would name a Todo or session outside the department (an event, a run, a comment's session), it shows `hidden` instead.
- Sessions: it sees and messages only sessions bound to its department, plus a live reply to the session that asked it for work. Unscoped sessions, the COO's included, are invisible to it.
- People: the org tools and its prompt show only the department's members, and it can assign, dispatch, delegate and spawn only to them (or assign to `@operator`).
- Notes: its Notes are `knowledge/departments/<slug>/`, plus the department's `sharedNotes`, even when Notes are switched off. Search and reads are rooted there, writes go only into the department's own folder (never to its `INSTRUCTIONS.md`, which becomes the `CLAUDE.md` every later session of the department loads, so only you write it), and the company `knowledge/state.md`, `knowledge/employees/` and `docs/` are out of reach unless shared. The department's own state file is `knowledge/departments/<slug>/state.md`: it is created by the department's first note write, as a title and a `## Current` section of keyed `- key: value` lines, and its sessions keep it through the note tools.
- Files: it may attach or publish only files inside the department's `workdirs` or its stage directory, and cannot browse managed files. On a remote host the files are that host's: its own `remoteCwd` and the department's stage directory there, checked by the hundredfold tools on that host; attaching by a path the gateway reads is refused.
- MCP servers: of the servers in `config.yaml`'s `mcp:` section, it gets the built-in `hundredfold` server and only those the department's `mcp` list names (`browser`, `search`, `fetch`, or a `custom` server's name); no list means `hundredfold` alone, and an agent's own `mcp:` list cannot add one the department does not name. Every other instance server is left out of the MCP config the gateway writes for the session (`tmp/mcp.json` on a remote host), so that file carries none of their credentials (an API key in `env`, a token in `headers`). A name the instance does not configure attaches nothing. Not confined yet: what Claude Code loads by itself (the profile's user-level MCP servers, plugins and claude.ai connectors, and the Chrome integration); see the guardrail paragraph below.
- Environment: a local session does not inherit the gateway's environment, where `${VAR}` references in `config.yaml` resolve. Its Claude Code (or, for an opencode agent, its opencode server) and everything that runs under it (its shell, its MCP servers), and the Claude Code that duplicating the session runs, get only the login basics (`HOME`, `USER`, `PATH`, `SHELL`, locale, terminal, temp and `XDG_*` directories, `SSH_AUTH_SOCK`), outbound proxy and CA settings, `CLAUDE_CONFIG_DIR` and Claude Code's model and `DISABLE_*` switches, and the variables its hooks and `hundredfold` server reach the gateway with (`HUNDREDFOLD_HOME`, `HUNDREDFOLD_INSTANCE`, `HUNDREDFOLD_GATEWAY_URL`, `HUNDREDFOLD_GATEWAY_TOKEN`), plus its own `HUNDREDFOLD_SESSION_ID`, `HUNDREDFOLD_SESSION_CAPABILITY` (the gateway's proof of that id) and `HUNDREDFOLD_DEPARTMENT`. An allow-listed server still gets its credentials, resolved into the session's MCP config. A tool the department uses that reads any other variable must find its setting another way, such as its own config file. A remote Claude session's environment is the remote login's plus its staged environment file, as before; a remote opencode server instead starts from an empty environment with only the allow-listed names of the remote login (see "A scoped agent on opencode" below). This stops inheritance only: a local session still runs as the gateway's user, so it can read the gateway's own environment (`/proc/<pid>/environ` on Linux) and any file the gateway can; see the guardrail paragraph below.
- Refused: cron, cost, connectors, configuration, global search, the skills API, sprint, label and department administration, and every live socket.

A scoped agent must use the `claude` or the `opencode` engine, nothing else, and may run on a remote host (below); cron jobs cannot target one, and connectors (Telegram) cannot open a session for one. A session whose agent has since left the department, or whose department has been opened, or that was created before its department was scoped, can no longer act or start a turn; start a new one. Any other engine is refused with a reason that names both: when the org loads (the agent is skipped), when a session is created, when its engine is switched and when a Todo's engine override names it.

**What a scoped session loads.** A scoped session does not run in the instance home. It runs in the department's stage directory, `<parent of the instance home>/.hundredfold-departments/.instances/<instance>/<slug>/` (`~/.hundredfold-departments/.instances/.hundredfold/<slug>/` for `~/.hundredfold`, `~/.hundredfold-departments/.instances/.hundredfold-staging/<slug>/` for `~/.hundredfold-staging`), which holds only:

- `CLAUDE.md`, generated from `knowledge/departments/<slug>/INSTRUCTIONS.md` (the department's own instructions), then this instance's `CLAUDE.md` when the department says `instructions: department+company`, then a fixed paragraph saying the session is scoped to the department, uses the hundredfold tools for company state, does not read the instance home, other repositories or other sessions' transcripts with its shell, and keeps its state in `knowledge/departments/<slug>/state.md` through the note tools. With the default `instructions: department`, the company `CLAUDE.md` is not loaded at all.
- `.claude/skills/<name>/`, a copy of each company skill in the department's `skills` list. No list means no company skills. A skill that contains a symlink (or a file that is not a regular file, or has no `SKILL.md`) is refused and logged, and copies nothing; the department panel then lists it under a warning instead of among the skills it offers, and a Todo in the department cannot request it. The same list limits what `skills` a Todo in the department can request (set time and dispatch time), and the session's prompt names the skills it has.

Do not edit the stage directory: it is regenerated, file by file, at boot, when a skill, the department's file or its `INSTRUCTIONS.md` changes, and before every scoped session starts, so an edit a session made to it is reverted by the next start, and so is any file a session leaves there: keep work in the department's `workdirs`, not in the session's starting directory. Its path never changes, so resume, fork and compaction keep finding the session's transcript. Each instance has a stage root of its own, named for its home, so two instances under one parent (`~/.hundredfold` and `~/.hundredfold-staging`) can scope departments with the same slug without sharing a directory. A stage directory made before that (at `~/.hundredfold-departments/<slug>/`) is moved to the new path once, with its transcripts, the first time the gateway prepares it. If it cannot be prepared the session is refused, never started in the instance home. A rate-limited scoped session never moves to an engine other than `claude` or `opencode`: it falls back only to a Claude account or an opencode link in its chain (every link stays scoped, as described below), and otherwise waits for its reset. Claude Code also reads instructions from every directory above its working directory, your home directory among them here, so a scoped Claude session's settings tell it to skip every `CLAUDE.md`, `CLAUDE.local.md` and `.claude/` instruction file above the stage directory (`claudeMdExcludes`), and a scoped turn is refused when the installed Claude Code reports a version older than 2.1.288 for `claude --version`, the oldest verified to honour it. On the gateway's own profile that also skips your own `~/.claude/CLAUDE.md` and `~/.claude/rules/`, since your home directory is above the stage directory; a named profile's own `CLAUDE.md` lives in the profile and still loads. What follows the Claude profile rather than the directory still loads: the profile's own user-level skills, plugins and settings, and its claude.ai connectors. On the default profile those are yours.

**A scoped agent on opencode.** An agent whose engine is `opencode` is confined to the same stage directory as a Claude agent, and the directory stays as it is: no second instruction file is written. The server is told where the stage's `CLAUDE.md` and `.claude/skills` are, by path, and is stopped from looking anywhere else.

- **What it needs.** OpenCode 2, version 2.0.32 or newer (verified against 2.0.32 and 2.6.6), and `engines.opencode.mode: server`. The agent still loads without them, and its turns are refused with the reason: a binary older than that (a 1.x included) or `run` mode. A new session, an engine switch or a Todo's engine override that names opencode is refused up front while the mode is not `server`, a fallback chain passes an opencode link over until it is, and `hundredfold doctor` names the mode or the version as a problem. A remote host needs opencode 2.0.32 or newer too. A Windows gateway refuses a scoped opencode session of its own (the session's private folders rely on POSIX file modes, which Windows does not have), in the same places; an agent with a `remoteHost` runs it there.
- **What it sees.** Only the stage directory's `CLAUDE.md`, the skills in the department's `skills` list (plus those opencode ships inside itself), and the MCP servers the department allows (`hundredfold` and the names in its `mcp` list). The company `AGENTS.md` and `CLAUDE.md`, other skills, other MCP servers and any `~/.claude`, `~/.agents`, system or ancestor-directory opencode configuration are not loaded: project and Claude Code discovery are switched off, and the server gets a config folder and a home folder of its own, empty, so what it reads is what the gateway staged. Your `git`, `gh` and similar tools keep their configuration.
- **It is checked, not trusted.** Before each turn, and before each message from the terminal's composer, the gateway asks the server what it has loaded (MCP servers, skills, configuration sources and plugins), and if anything is outside the department's set it refuses the turn and stops the server. Something that arrives while a turn is running is found before the next one, not in that turn: a message steered into a running turn is not checked, nor is what you type straight into opencode's own terminal view. A server that does not answer is replaced for a turn; a composer message is not sent, and can be tried again. Instruction files are the one thing the server does not report; they rest on the switches above and the version floor. A skill offered by an MCP server the department allows does not refuse the session, but the agent is not given it. A change to the department's `mcp` list reaches a running server with its next turn, not with a message from the composer.
- **What is shared.** opencode's sign-ins and session database (`XDG_DATA_HOME`) stay the real ones, as Claude's login is shared by a scoped Claude session, so signing in through opencode applies to a scoped agent too. **An OpenCode Console organisation stops scoped agents on OpenCode 2.6.** While opencode is signed in to one, 2.6 loads the organisation's own configuration, instructions, skills and MCP servers into every server and fetches them again every few minutes. They are not the department's, so its opencode sessions are refused ("it loaded a configuration with no path"), even when the organisation's configuration is empty. To run scoped agents on opencode, sign out of the Console on that host (`opencode auth logout`) and give them their models through `engines.opencode.accounts`; or put the department's agents on the `claude` engine.
- **Keys.** The server does not inherit the gateway's environment, so a provider key in the gateway's environment (or in a remote user's login environment) does not reach it. It gets the keys of the `engines.opencode.accounts` its agent may use, and what it was signed in with through opencode. To use OpenRouter, or any provider, from a scoped opencode agent, declare it as an opencode account or sign in to it through opencode.
- **Chains.** A scoped session's fallback chain may mix opencode accounts, Claude accounts and models on a provider an opencode account declares, OpenRouter among them, in the order written. Every link keeps the session's department and stage directory: a Claude link runs as a scoped Claude session, an opencode link as described here. A link on any other engine is passed over as `scoped`.

**On a remote host.** A scoped agent may set `remoteHost`, as any agent can. Its sessions then run on that host in a copy of the department's stage directory, `<remote.root>/.hundredfold-departments/<slug>/`, made by the same generator and synced the same way, file by file, before every scoped session starts there: an edit a session made is reverted, and a copy that was wiped is restored. The agent's own `remoteCwd` is its work area, created if it is missing: the session's prompt names it, and work goes there, not in the stage directory, which the whole department shares. The session's instance home on the host holds only what reaches the gateway, never links into the mounted instance home, and no `CLAUDE.md` is linked into any directory for it. Claude Code also reads the instructions in every directory above its working directory, and an unscoped colleague whose `remoteCwd` is `remote.root` has the company `CLAUDE.md` linked there, so the session's settings tell Claude Code to skip every `CLAUDE.md`, `CLAUDE.local.md` and `.claude/` instruction file above the stage directory (`claudeMdExcludes`); a host whose Claude Code reports a version older than 2.1.288 is refused. The exclusions cover every directory above, so when no Claude profile is configured and `remote.root` sits under the remote user's home, that user's own `~/.claude/CLAUDE.md` is skipped too. A scoped opencode agent gets the same confinement as locally, staged on the host (its config folder and empty home are made there, and the server starts from a cut environment, so the remote login's provider keys do not reach it), takes none of the Claude-only steps above, and needs opencode 2.0.32 or newer on the host. The gateway applies the department's scope to it exactly as to a local session, and its environment carries `HUNDREDFOLD_DEPARTMENT`. Its Claude profile is chosen as for any remote agent (`remoteClaudeConfigDir`, else `remote.claudeConfigDir`). The remote path is not keyed by instance: `remote.root` is already one instance's own on a host, so two instances that use the same host need different `remote.root` values. No remote agent, scoped or not, may have a `remoteCwd` that is or lies inside `<remote.root>/.hundredfold-departments`. A scoped agent's work area must also not contain it, nor be, contain or lie inside `remote.mount`, and `remote.mount` must not overlap `<remote.root>/.hundredfold-departments`, or the agent is refused at load; nor may the work area or the stage directory overlap the host's own stage directory (`~/.hundredfold-remote-stage`, which holds every remote session's gateway token), or the session is refused when it starts.

**This is a guardrail, not a sandbox.** It is enforced in the gateway and the hundredfold tools. A scoped agent's sessions still run as your user with a shell, and a session that deliberately uses that shell can read the instance home, other repositories and credentials, and reach the gateway around the tools. On a remote host the same shell can reach the mounted instance home. Put nothing in a scoped department you would not trust its account with.

**A broken file never opens a department.** Every successful load records the scope. A file that is refused (YAML that does not parse, a `name` that is not the directory's, an unknown `scope`, or a non-open scope on `system` or `org`) or deleted leaves the department at its last recorded scope; one that has never loaded is held as `dedicated` until it does, but only if its text has a `scope:` key with a value other than `open` (so `scope: scopd` counts), or if the file cannot be read at all; otherwise the department stays open, so an old `department.yaml` the parser refuses (earlier templates described one that nothing read) confines no one. The refusal is logged and shown on the department panel either way. Write `scope: open` to open a department. A bad entry in `workdirs`, `skills`, `mcp` or `sharedNotes` is dropped with a warning and the rest of the file still applies. While a file is refused its lists do not apply, so its sessions get no company skills and `hundredfold` as their only instance MCP server. A near-miss name such as `department.yml` is logged and not read.

The org page shows a department's scope as a badge on its group box. Click the box to open the department panel: its details, scope, working directories, skills (with a warning for any listed skill the stage directory refuses, such as one containing a symlink), MCP servers (with a warning for any listed name this instance configures no server for, which a session would not get either), shared Notes, instructions, members and the file to edit. Its scope can be changed there; the rest is edited in the file. Sessions bound to a scoped department carry a badge with its name. `GET /api/departments` and `GET /api/departments/:slug` carry the same fields, and `PATCH /api/departments/:slug` (operator only) rewrites the file, keeping keys it does not know but dropping any comments in it, and refuses a scope change that would strand a holder.

### Todos

Todos are deliberately authored work in the live ledger. Agents find and update their assigned Todos, move finished work to in review, and use blocked only when they cannot proceed. Closing, cancelling and archiving Todos are the operator's, except that the operator can grant one agent the right to close (see below).

Assigning a Todo, or changing its status, starts nothing. A session starts when the Todo is dispatched (`dispatch_work_item`), or when the scheduled walk over the open Todos starts it from the backlog (its rules file, in the instance home, says what it may start and when). For a multi-step job, split the work into child Todos and delegate them; use cron for scheduled prompts.

### Closing Todos

Two things close a Todo without the operator's click. An agent that owns a Todo above another closes work in its own tree, with no setup (the ancestor owner, next). `closeTodos` is the operator's grant for a reviewer that sits outside the tree.

**The ancestor owner.** An agent that is the assignee of a Todo above another (its parent, its grandparent, any depth) may move that Todo to `done` with `update_work_item { status: "done", note: "<why>" }`, provided that ancestor is executing or blocked and its assignee is in the live org (not a system agent). From in review that accepts the work. From any other open status (backlog, executing, blocked) it closes the Todo without review: for a duplicate, or work that is no longer needed. The same standing lets the owner set that Todo's dispatch config (`set_work_item_dispatch`, for instance `autoStart: false` so the board walk does not start a duplicate), whoever created it.

- **Whoever produced it, the owner included.** The owner may close a sub-Todo it produced itself, or one a deeper Todo's owner produced, or one it never touched. A session still working the Todo holds the close, except the caller's own session; the owner cannot close over another session's running turn.
- **Always with a reason.** A close without a `note` is refused. For a duplicate, the note names the Todo that carries the work. The gateway posts the note as `Accepted as done by <agent>, who owns the parent Todo. Reason: <note>` from review, or `Closed as done without review, from <status>, by <agent>, who owns the parent Todo. Reason: <note>` from any other status; either says `... who owns ancestor Todo <id>` when the owned Todo is not the direct parent. The event log records the close under the agent's own session with `parentOwner: true`, plus `ancestorOwner` (the ancestor's id) for a deeper one, `ownWork: true` when the owner produced the Todo, and `closedUnreviewed: true` when it was not in review. A dispatch-config change made on this standing is recorded as a note event under the agent's session, with the fields it set, `parentOwner: true` and `ancestorOwner` for a deeper one.
- **A root never qualifies.** A Todo with no ancestor cannot be closed this way, so every tree ends at a root whose review goes to the operator, or to the owner of its own parent, and so on up to the operator. The self-review ban still holds one level up: closing a sub-Todo records that its work went into the ancestor's deliverable, and that deliverable is reviewed by someone other than the owner.
- **Standing is read live.** An ancestor in backlog or in review, a closed one, one assigned to the operator or to a name that has left the org, or an unassigned one gives no standing; the walk goes on to the next ancestor up.
- **Open sub-Todos still hold the close.** Close bottom-up: each close keeps its own note, and the parent closes once its sub-Todos are done.
- **Everything else is unchanged.** Cancelling, reopening a closed Todo and `cascade` stay the operator's. Sending a Todo back from review belongs to the owner of the direct parent only. So does accepting a delegated child that is still executing (its producer's session stopped and the owner not having worked it): that close is an accept, and keeps its wording; any other close of an executing Todo is recorded as without review.
- **What it allows.** Any agent can move a Todo under an executing Todo it owns and close it, whether it is a subordinate's Todo or the agent's own root. The root it ends up under still goes to the operator.

`closeTodos: true` in an agent's YAML lets that agent's sessions move a Todo to `done`, so a reviewer an automation starts (for example from a hook on a Todo's status change; the repository's hooks documentation has a worked example) can check the work, merge it and close the Todo without the operator's click.

```yaml
name: release-reviewer
persona: Checks a finished pull request, merges and deploys it, then closes the Todo.
closeTodos: true
```

- **Only the operator grants it, by editing the file.** It is not an editable field: `PATCH /api/org/employees/:name` rejects it like any unknown field, and no session or tool can set it. A built-in system agent cannot be granted it either.
- **It is read from the live org when the agent acts**, so deleting the line or setting it to `false` stops that agent's next close once the gateway has reloaded the org (about a second after the file changes), including from a session that is already running.
- **From in review only, and `done` and nothing else.** The grant exists to close reviewed work, so a close from backlog, executing or blocked is refused (move the Todo to in review first). Cancelling, reopening a closed Todo and closing a Todo's open sub-Todos along with it (`cascade`) stay the operator's. Every other status move by the agent is an ordinary agent move.
- **A reason is required.** `update_work_item { status: "done", note: "<why>" }` without a `note` is refused. The gateway posts it on the Todo as `Closed as done by <agent>. Reason: <note>`, and the Todo's event log records the close under the agent's own session with `closeTodos: true`, not under the operator.
- **Never its own work.** Except under a Todo it owns (the ancestor owner above), the agent cannot close a Todo it had a hand in, from any of its sessions: one where a session of the agent was linked to work on it, where the agent moved it to `executing` (other than sending it back from review), or where the agent made the latest move into review. Review it, send it back, and close it once someone else hands it in again.
- **When the operator tells it to, in a web chat they opened with it.** While the operator is talking to a granted agent in a chat they opened with it in the web console, `update_work_item { status: "done", asOperator: true, note: "<why>" }` closes a Todo that is in review for the operator, including work the agent did in another session, because the operator is the one deciding. A chat that is itself the Todo's working session (it picked the Todo up, or a delegation landed it there) still cannot close it, under the self-review ban: close it from another chat, or leave it to the operator. Only a turn the operator's own message started counts. A delegation brief or a message from another session that lands in the chat, and a sub-Todo's report back, run there too, but they are not the operator talking, so `asOperator` is refused on those turns. The close is recorded as the operator's, with the agent that carried it out named on the event (`asOperatorEmployee`), and the reason posted on the Todo as `Closed as done for the operator. Reason: <note>`. It is still `done` and nothing else, and it needs the grant: an agent without `closeTodos` is refused. A chat connector, a session started by an `@mention` on a Todo, a delegation, a cron run, or a session another session spawned never counts as the operator talking, so there `asOperator` is refused whatever the agent holds.
- **The usual guards still apply.** A Todo with open sub-Todos cannot be closed. An agent in a scoped department can reach only its own department's Todos; an agent in an open department reaches every department's Todos, as its other moves already do, so grant `closeTodos` there with that in mind.

The agent panel on the org page shows a **Can close Todos** badge for an agent that has the grant.

The operator's own coordinator chat (the top-level session with no agent, opened from the web console or a chat connector) has the same `asOperator` close with the same rule about whose turn it is. It closes a Todo for the operator only on a turn the operator's own message started: a message the operator typed, or a first prompt the operator sent, in the web console, or a message that arrived in the chat connector's own conversation. A send from another session, a delegation brief and a sub-Todo's report landing in the chat run there too, as notifications, and are not the operator talking, so `asOperator` is refused on those turns. After a callback the coordinator asks the operator to close the Todo (it can stay in review until they do) rather than closing it itself. A session the gateway started (a cron run, a delegation, a Todo mention, a hook) never counts.

### Todo departments

By default a Todo's department is open: any slug a writer names becomes one (and mints its ID prefix), and assigning a Todo moves it into the assignee's org department. To classify Todos by the work instead, close the set in `config.yaml`:

```yaml
gateway:
  todoDepartments:
    allowed: [client, platform, general]
    default: general
```

Then create and the operator's edit pen accept only those slugs, a Todo created without one lands in `default`, and assignment or delegation never changes a Todo's department. Todos already in another department keep it (and their ID) until the operator moves them.

A department nobody should file into any more can be archived, from the `⋯` menu on its Todos page or with `POST /api/departments/:slug/archive` (operator only). An archived department takes no new Todos: a create into it is refused with an error naming it, whether it comes from the web UI, `create_work_item`, the HTTP API or a cron job, and so are a sub-Todo under one of its Todos and an edit that moves a Todo into it. Assignment never moves a Todo into it, and a delegation to one of its members files the new Todo in no department (one to a scoped department's member is refused, since that Todo could live nowhere else); a `gateway.todoDepartments.default` archived after the fact counts as no default. It leaves every department list and picker: the Todos page's department menu shows it only under "Show archived", and `list_departments` and `GET /api/departments` return it only with `includeArchived`, as `archived: true, selectable: false` (a scoped session's listing always includes its own department). Nothing in it changes: its Todos keep their IDs and stay readable, searchable and editable, and its ID prefix stays reserved, so no new department can take it. Archiving a department that still has members or open Todos is refused until it is confirmed (`confirm: true`, or the second click in the dialog), and the department `gateway.todoDepartments.default` names cannot be archived. `POST /api/departments/:slug/unarchive` brings it back.

**Moving Todos to another department.** A Todo's department is the operator's to change, in the edit pen on the web or with `move_work_item_department { id, department, includeSubtasks? }` (`POST /api/work-items/:id/department`). A move to another department works only in a chat the operator opened, on a turn the operator's own message started: the coordinator chat, or an agent holding `closeTodos` in a web chat the operator opened with it, the same standard as the `asOperator` close above. An agent without that grant is refused even in such a chat, a scoped department's agents included, so none can send Todos out of its department on its own. Any other session (an agent's own, a cron run, a delegation or spawn, a message from another session) is refused such a move with an explanation, whatever the Todo's assignee or body says. The move is the pen's own write, so every refusal is the pen's: a department outside `gateway.todoDepartments` is refused, so is an archived one, a sub-Todo of a scoped or dedicated department stays with its root, and a move that would leave an open Todo with a holder who may not hold it there is refused naming the Todo and the holder.

Sub-Todos are explicit. Without `includeSubtasks` only the Todo asked about moves (a root's sub-Todos stay where they are, except across a scoped or dedicated department's boundary, where the ones in its department go with it to keep the tree whole). With `includeSubtasks: true` the Todo and every sub-Todo beneath it move, the Todo first and then each sub-Todo through the same write; a sub-Todo that cannot move is reported and the rest still move. The tool's answer lists `moved` (id, title, from, to), `unchanged` (already there), `refused` (id and the pen's reason, with `holders` when a holder blocks it), `leftBehind` (sub-Todos still in another department), the new department's `departmentPrefix`, and `project` (`from` and `to`) when the move changed or left one. Each move is recorded on the Todo with the department it left and who carried it out, and the activity log carries the department the Todo left, as for the pen.

A Todo's ID never changes when it moves: it keeps the prefix of the department it was created in, so there is no old ID to redirect and nothing to alias. `departmentPrefix` is the prefix new Todos in that department get. Naming a department that does not exist yet creates it, as the pen does, so check `list_departments` first; text with a colon is read as `department:project` and never creates one.

**Moving a Todo between projects.** `department` also takes a ref into the Todo's own department: `platform:website`, or `platform:-` for no project. That moves no department and changes only the project, so it needs no operator chat: it is open to whoever may change the Todo's labels (the operator, its creator and its assignee). `includeSubtasks` stays the operator's, and a sub-Todo is always in its top-level Todo's project.

## Ranks

A rank decides who an agent reports to when its file does not say, and whether it has a say over the Todos of the agents below it. It does not limit who an agent can message or hand new work to; a scoped or personal department does (see "Cross-department" below).

| Rank | What it adds |
|---|---|
| **executive** | The root of the organization, with standing over every Todo. Use it for one agent at most: with several, the first by `name` is the root, and the others have only a manager's say. Leave it unused and {{portalName}} is the root. |
| **manager** | Can assign, dispatch and hand on the Todos of any agent below it in the reporting tree. |
| **senior** | Reports to a manager or executive in its department by default, and is the default manager of `employee`s when there is neither. |
| **employee** | The lowest rank; the dashboard shows it as "Agent". |

## Communication

- **Downward**: Higher-ranked agents delegate work through sessions and Todos
- **@mentions**: `@name` in a Todo comment wakes that agent, except the Todo Dispatcher, which is never woken this way, and {{portalName}}, which only the operator can wake. In a chat it is plain text
- **Todo-ledger**: Agents check and update their assigned Todos
- **Cross-department**: Agents can hand new work to agents in other departments. The exceptions: agents in a scoped or dedicated department can hand work only to each other (others can still hand new work to them), a person's own agents (in a personal department) are reached only by that person and their other personal agents, and the Todo Dispatcher is never given work, only started by the gateway

## Default Organization

A new instance has three:

- **{{portalName}}**, the COO and root. It has no file: its instructions are `CLAUDE.md`, and its engine and model are the instance's defaults.
- **Assistant**, a general-purpose agent, at `org/general/assistant.yaml`.
- **Todo Dispatcher**, a built-in agent in the `system` department that hands out Todos. Its engine, model and effort can be tuned; its persona cannot.

If the software team was chosen during setup, it also has seven agents in `org/engineering/`: a principal, a senior and a junior developer, a QA for each, and a release engineer. Their files are ordinary ones, to be changed or removed like any others. They work by the `software-team` skill and keep their notes in `knowledge/software-team.md`. The team also brings two hooks, under `hooks` in `config.yaml`. `software-team-first-look` starts the release engineer when a Todo in that department is in review for the operator, and `software-team-clean-up` when a top-level Todo there is closed. The release engineer has `closeTodos: true`, to close Todos that the operator has labelled `auto-merge`. Agents must never add or remove that label. `hundredfold setup --team software-team` adds the team later without replacing anything that is there.

### New Todos and the active sprint

A new top-level Todo that names no sprint joins the active sprint, since new work is usually wanted right away and moving it out afterwards is one step. It applies to every way a Todo is made: the web New Todo form (which pre-selects the active sprint in its Sprint chip, where it can be changed or cleared), `create_work_item`, `POST /api/work-items`, and the Todos the gateway makes itself (a cron run, a delegation, an app, a Todo a member files). The Todo's activity shows it was placed by default.

- **No active sprint:** the Todo is created with no sprint, and no error.
- **A sprint named wins.** `sprint` takes an id, a name, or `active`, as it does on edit.
- **Opting out:** send `sprint: null` (or the filter word `none`) to create the Todo in no sprint. Leaving `sprint` out is "use the default", and `null` is "none": the two are kept apart through the HTTP API, the MCP tool and the web form. A department-scoped session cannot name a sprint (sprints are the operator's), so it cannot opt out and always takes the default.
- **Sub-Todos get no default.** A sub-Todo follows its top-level Todo's sprint, whatever that is, and naming a sprint on one is refused.
- **Retries:** a create replayed under the same `idempotencyKey` returns the Todo the first call made, as it is now, and never places or moves it. A retry that opts out where the first did not (or the reverse) is a conflict.
- **Create, then make it a sub-Todo:** a root in a sprint cannot be re-parented (take it out of its sprint first), so a Todo created only to be moved under another one needs `sprint: null` on the create, or is better created under its parent directly.
- **Nothing changes retroactively:** existing Todos stay where they are.

To turn the default off for the whole gateway, set `gateway.todoDefaultSprint: false` in `config.yaml` (unset means on). A Todo that names a sprint, including the web form's pre-selected one, is still placed there.

### What an agent's Todo list and search read

`list_work_items` and `search_work_items` read the running sprint when the caller names none, so a session sees the sprint being worked and not every Todo in the company:

- **Default:** the sprint the server has running, whatever Todo the session works. No sprint running means every sprint, and the result says so.
- **Naming sprints:** `sprint` takes a sprint name or id, `active`, `none` (Todos in no sprint), a list of those, or `all` for every sprint. `all` cannot be combined with other entries, and no sprint can be named `all`, `active` or `none`.
- **Not scoped:** a `parentId`, `rootId` or `needsAttentionFor` read names its own subject and covers every sprint, and `get_work_item` and the other lookups by id are untouched.
- **Reported:** the result carries `sprintScope` (`applied`: `active-sprint`, `named` or `all`, the `sprints` read, a `reason` when it read everything without being asked to, and a note), and an empty scoped page says so in its hint. A caller that must see everything, such as a check that a Todo is not already tracked, passes `sprint: "all"`.

Only calls made through the agent tools are scoped. The web app's own sprint filter, and the HTTP API for anything that is not an agent session, return what they are asked for and carry no `sprintScope`; `?sprint=all` is accepted there and means no sprint filter.
