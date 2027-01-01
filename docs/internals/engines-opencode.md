Contributor notes. For how to use this, see [opencode](../engines-opencode.md).

# opencode Engine

[opencode](https://opencode.ai) is an open-source terminal coding agent that brings its own provider. By default Hundredfold wires it in as a batch engine: one `opencode run` per turn, JSON on stdout, no PTY. The opt-in [server mode](#server-mode-and-the-terminal-view) keeps an `opencode serve` per session instead, and adds the dashboard terminal view.

> **Metered cost.** Like Pi and Hermes, and unlike the subscription-wrapped engines (claude, codex, grok), opencode bills on whichever provider you authenticate. `opencode auth login` supports an Anthropic Claude Pro/Max login as well as API keys — check which one you signed in with before running opencode on high-volume work.

---

## Installation

```bash
curl -fsSL https://opencode.ai/install | bash
```

Then sign in:

```bash
opencode auth login
```

Credentials live in opencode's own data directory (`~/.local/share/opencode/auth.json` on Linux/macOS for 1.x; OpenCode 2 keeps them in its database there, importing `auth.json` the first time it opens a 1.x data directory). Hundredfold only resolves the binary from `PATH`; every provider decision is the CLI's own.

Check what the gateway will see:

```bash
opencode models
```

---

## Supported opencode versions

| Mode | opencode 1.x | OpenCode 2 (2.x) |
| --- | --- | --- |
| `run` (default) | Supported. | Supported. Hundredfold reads the binary's `--version` and adds `--standalone` to a 2.x turn, so the v2 CLI does not start (and leave behind) its background service, and reads the turn's cost back from opencode once it ends ([why](#cost-of-a-turn-on-opencode-2-run-mode)). |
| `server` | Supported from **1.18.31**. | Supported from **2.0.28** (verified on 2.0.28 and 2.0.29). See [Server mode on OpenCode 2](#server-mode-on-opencode-2). |

A server that reports an older version than these, or no version, or a major
past 2, is refused. That host's turns then run in `run` mode for an hour
before server mode is tried again.

Each host is driven in the API its own binary speaks. A 1.x server's health
answer (`/global/health`) is JSON with its version. A 2.x server answers every
1.x route with its web UI's page, so Hundredfold then reads the version from
`/api/info`. One gateway can therefore run 1.x and 2.x hosts side by side, and
a host can be upgraded on its own. [opencode-2-upgrade.md](opencode-2-upgrade.md)
is the step-by-step upgrade and rollback for a host. It covers the binary,
plugins, credentials, the file indexer and the background service.

**Version detection.** Hundredfold reads the version from the binary itself before
starting anything. The local binary's version is cached by its real path and
modification time, so a symlink swap is seen at once. A remote host's comes
with its facts (`opencode --version`), which the gateway reads once per run.
After upgrading a remote host, `hundredfold restart`. Until then a server start
there notices the mismatch and restages once.

The version decides four things:
- the shape of the staged MCP config (see [The company toolset](#the-company-toolset-mcp));
- `--standalone` on `run` turns and on model discovery (`opencode models`, `opencode api model.list`);
- the terminal view's argv;
- which server turn drives the session.

**Your `cliFlags` win.** Any `--standalone`, `--standalone=<value>` or
`--no-standalone` there is passed as written and Hundredfold adds nothing.

**Plugins.** opencode plugins written for 1.x (a default-exported `Plugin`
factory) do not load on 2.x (`Plugin must export a default definition with an
id and an effect or setup function`). [`examples/opencode-plugins`](../../examples/opencode-plugins/)
has a 2.x replacement for a pre-stream-400 retry. opencode no longer falls back
between models by itself: model and provider hops are gateway
[fallback chains](fallback-chains.md), and a host that still runs a fallback
plugin is reported (see [opencode internal fallback is removed](fallback-chains.md#opencode-internal-fallback-is-removed)).

---

## Configuration

```yaml
engines:
  opencode:
    bin: opencode          # optional — PATH-resolved when absent
    model: anthropic/claude-sonnet-5
    fallback: [pi]         # engines to try when opencode cannot serve a turn
    disableFff: true       # default; false lets opencode run its file indexer
    disableSubagents: true # default; false lets opencode offer its own subagent tool
    commandTimeoutMs: 1800000  # default (30 min): the longest one shell command may run; 0 turns it off
```

Model ids are opencode's own `provider/model` form, exactly as `opencode models` prints them. The model half may contain further slashes (`openrouter/meta-llama/llama-4`); only the first one is structural.

**Effort levels are the model's variants.** opencode's reasoning-effort control is the model *variant*, and opencode lists the variants each model has (`high` for one model, `low` … `max` for another, none for a third): 1.x in `opencode models --verbose`, 2.x in its server's `GET /api/model`, read with `opencode api model.list --standalone`. Discovery turns those into the model's effort levels, so the effort picker offers exactly what the model accepts, and a model with no variants has no picker. The level reaches opencode as `run --variant <level>` (1.x), `-m provider/model#<level>` (2.x `run`), the prompt body's `variant` (1.x server) or the `variant` of the session's model ref (2.x server; the model is posted again when only the variant changed). A level the model does not list is never sent, and neither is `default`. A `--variant` in `cliFlags` wins over the picker's level (on a 2.x `run`, which has no such flag, it is moved onto the model as `#<level>`). A turn with no model named (no model on the session and no `engines.opencode.model`) sends no variant, since opencode picks its own model.

The `models.opencode` block can still state a model's levels by hand: an entry with `supportsEffort: true` and `effortLevels` turns a model's picker on, a list on a model that already has levels replaces them, and `supportsEffort: false` switches a model's picker off:

```yaml
models:
  opencode:
    models:
      - { id: opencode/some-model, label: some-model, supportsEffort: true, effortLevels: [low, medium, high] }
```

The terminal view is a client of the session's server and sends no turns of its own, so it has no variant to pass.

### Subagents (`disableSubagents`)

opencode's own subagent tool (`subagent` on OpenCode 2, `task` on 1.x) starts a conversation inside the session that has no session, Todo or cost of its own in Hundredfold, and no one can stop, read or answer it. By default (`disableSubagents` true, or absent) Hundredfold denies it on every opencode process it starts, `run` and `server`, local and remote, so an agent delegates through Hundredfold (`delegate_task`, `spawn_session`) instead.

The deny is `OPENCODE_CONFIG_CONTENT`, opencode's inline config, set to `{"permission":{"subagent":"deny","task":"deny"}}`. That layer beats the operator's global config and a project `opencode.json` (checked on 2.0.32 against a project file that allows the tool); the staged `OPENCODE_CONFIG` file would not. An `OPENCODE_CONFIG_CONTENT` the gateway inherits is kept and added to: its `permission` entries stay, and an OpenCode 2 `permissions` rule list gets a closing deny rule (the list is ordered and the last rule wins). A remote host's own value cannot be read from the gateway, so on a remote process the variable is Hundredfold's alone.

An agent the operator defines in their own opencode config with an explicit `allow` for the tool still has it: an agent's permissions beat the global ones. That is the operator choosing it for that agent, and Hundredfold does not rewrite their agents.

`disableSubagents: false` sets nothing. The option is read each time a process is spawned, and a server already running for a session is replaced on the session's next turn when the option changed, so the change applies to it too. The setting was checked on OpenCode 2.0.32 and 1.19.0 (1.x reads the same `permission` map under its `task` key; server mode was checked on 2.x only).

### The file indexer (`disableFff`)

opencode bundles an fff file indexer and watcher that pegs a CPU on a work root with many nested repos or worktrees (anomalyco/opencode#50719; still present on opencode 1.19.0, and still bundled and on by default in OpenCode 2.0.29, which honours the same variable). By default (`disableFff` true, or absent) Hundredfold sets `OPENCODE_DISABLE_FFF=1` on every opencode process it starts: `run` turns and servers in server mode, the terminal view's attach client, locally and over SSH. A host wrapper script around the `opencode` binary that exports the variable is no longer needed (and `opencode upgrade` overwrites such a wrapper anyway).

`disableFff: false` means only that Hundredfold does not set the variable. One that the gateway inherits from its own environment is not stripped, since Hundredfold's environment scrub leaves operator `OPENCODE_DISABLE_*` settings alone.

The option is read each time a process is spawned, so a hot reload applies to the next process. A server that is already running keeps the environment it started with until it is restarted (it stops when it goes idle, or when you stop the session's server).

The option can be dropped once opencode bundles `@ff-labs/fff-bun` >= 0.11, or anomalyco/opencode#50719 is fixed.

### Command timeout (`commandTimeoutMs`)

opencode's shell tool (`bash` on 1.x, `shell` on 2.x) runs a command for as long as the model asks:

- **1.x** has a 2 min default, but takes any `timeout` the model passes.
- **2.x** defaults to 120 s in the foreground and takes `0` for none. Background commands have no timeout at all.

So a hung command, or one waiting for input, can hold a turn indefinitely. Upgrading to 2.x does not change that.

`commandTimeoutMs` (default 30 minutes; `0` turns it off) is a hard ceiling:

- **Where it applies:** every shell command an opencode turn runs, on 1.x and 2.x, locally and on remote hosts.
- **What happens:** a command that asks for more, for `0`, or for no timeout gets the ceiling. The command is stopped there and the model is told (`Command exceeded timeout of … ms`), and the turn carries on. 1.x and 2.0 stop it themselves; 2.6 moves it to the background, where the plugin stops it. 2.6 waits at most 10 minutes for a foreground command. A smaller timeout the model asks for is kept.
- **Background commands:** 2.x background commands (`background: true`, such as a dev server) are not capped. They do not hold the turn.

**How it is enforced:** a small opencode plugin in this package (`assets/opencode/command-timeout/`) caps each shell call's timeout before it runs. Hundredfold lists it in the config it stages for each session, beside the operator's own plugins: as a module on 1.x (`plugin`) and as a package on 2.x (`plugins`). The ceiling travels in `HUNDREDFOLD_OPENCODE_COMMAND_TIMEOUT_MS`.

- A remote host uses the plugin from its own `hundredfold` install, so it needs no setup.
- The value is read each time a process starts, as for `disableFff`. A server already running keeps the ceiling it started with.
- An opencode run by hand in a terminal does not get the ceiling.

### Command policy

Every shell command a session runs is judged by the gateway's command policy first: a Claude session through its PreToolUse hook, an opencode session through a plugin that asks the same function (`assets/opencode/command-policy/`, listed in the staged config beside the timeout plugin, on 1.x and 2.x, locally and on a remote host). A refused command is not run; the model is told the reason and the turn carries on. There is no setting for it.

What the plugin applies is the policy's destructive-command and secret-exfiltration rules. The remote HUNDREDFOLD_HOME containment rules need facts about the session's mount and stay Claude-only.

**Recursive removal.** `rm` with a recursive flag (`-r`, `-R`, `-rf`, `--recursive` or a prefix of it, in any spelling or order, quoted or escaped, before or after the paths) is refused when a path names:

- the filesystem root (`/`, `/*`, `//`, `/.`, or anything that normalizes to it, such as `/usr/..`);
- a home directory or all of its contents: `~`, `$HOME`, `${HOME}`, `"${HOME:?}"/*`, `~/*`, a wildcard straight below a home (`~/.[a-z]*`), or a user's home under `/home` or the macOS equivalent;
- a top-level directory or all of its contents (`/usr`, `/etc`, `/var`, `/home`, `/srv`, `/opt`, `/root`, ...), or a wildcard or brace expansion that could name one (`/us*`, `/{usr,etc}`);
- a child of an operating-system tree (`/usr`, `/etc`, `/boot`, `/bin`, `/sbin`, `/lib*`, `/dev`, `/proc`, `/sys`, `/run` and the macOS system directories): `/usr/lib`, `/etc/ssh`, `/boot/grub`; and a wildcard right below any protected top-level directory (`/var/[a-z]*`).

Anything more specific is allowed: `/tmp/x`, `/var/lib/app/data`, `/srv/work/clone`, `/opt/app`, `/mnt/data`, `/usr/local/share/x`, `/home/alice/project`, `~/project`. So are `/tmp` and `/var/tmp` and their contents, which are scratch space. The same holds after `sudo`, `env`, `nice` and the like, after `;`, `&&`, `|`, newlines, backticks and parentheses, and for `/bin/rm`. A command that is not `rm` is never refused for what it contains: `grep -rn rm src` and `cp -r /usr/share/x /tmp/y` are fine.

The policy reads the command as text, twice: once split at every `;`, `&`, `|`, newline, backtick and parenthesis, and once split only where the shell splits it (a separator inside quotes or after a backslash is part of a word). A removal is refused when either reading refuses it. So a root removal that follows a separator inside a heredoc or a quoted string (`bash -c 'cd /tmp; rm -rf /'`) is still refused, since a heredoc fed to `cat` and one fed to `sh` look alike, while example text that names a specific path is not. It also judges what is handed on to run: the script of a shell's `-c` (with the words after it in place of its `$0`, `$1` and `$@`), `eval`, `su -c`, `runuser -c` and the like, the command `runuser -u` runs, the commands of a `$( )` or backtick substitution inside quotes, and the command of a `find` `-exec`, `-execdir`, `-ok` or `-okdir`.

**`find` from a protected path.** Where a `find` starts at one of the paths above, its `{}` is also read as that path, or as everything in it, so `find ~ -exec rm -rf {} +` is refused like `rm -rf ~`, and `-delete` is read the same way (`find ~ -delete`, and `find ~ -type f -delete`). A `-name` or `-path` test that not every name passes narrows that (`find ~ -name node_modules -prune -exec rm -rf {} +` and `find ~ -name '*.pyc' -delete` are allowed); a test such as `-type`, `-mtime`, `-empty` or `-regex` does not, and nor does a `-path` written from `/` where the `find` starts at a home (or the other way round), since where the home is, is not known. A test that narrows it can still pick a protected place below the start, and that is refused too: `find / -name etc -exec rm -rf {} +`, `find / -path '/usr/*' -delete`. Only listed places are known: the top-level directories and, where a test passes any name, what is in them; the homes under `/home` and `/Users` and what is in them, likewise; and a few children of `/usr`, `/etc`, `/boot`, `/lib` and `/System` by name. A place picked by a name that is not listed is not seen, so `find /etc -name nginx -delete` is allowed although `rm -rf /etc/nginx` is refused. The work spent on this is bounded for each command: once it is used up, or where a `find` starts from too many places, its tests are not read and its commands are all taken as reached, and a command too long to judge again is taken as removing the path.

The rule does not see a removal run through `xargs` or `busybox`, a path assembled at run time (`${x:-/}`, `~+`, a shell's loop variable as in `for f; do rm -rf "$f"; done`) or a relative operand after a `cd` (`cd / && rm -rf *`); like the rest of this layer it is a guard against a mistake, not a sandbox.

A command the policy cannot read, such as one of many megabytes that overflows a scanner, is refused. A Claude session's shell command, or `Write`, `Edit` or `MultiEdit` call, too large for the gateway to accept (over 8 MB with its hook data) is refused by the hook relay, since nothing has judged it.

If the policy module cannot be loaded (a broken or partial install), the plugin refuses every shell call with `command policy unavailable: <reason>` rather than letting them run.

### The first turn on a fresh home (1.x)

opencode 1.x installs `@opencode-ai/plugin` from npm into each of its config
folders (`~/.config/opencode`, `~/.opencode` and `OPENCODE_CONFIG_DIR`) in the
background, and waits for that install before a turn only when a plugin is
configured. Hundredfold always stages plugins, so the gateway runs the install
itself when it starts: one `opencode models`, which exits once the install has
finished. A turn that arrives first waits for that run and says so in the chat.
The run is stopped with the gateway. It takes minutes on a slow or busy host.

A run that does not finish (no network, say) is not tried again for 10 minutes,
and turns then start as they would without it. OpenCode 2 has no such install.
Not installed ahead, so the first turn there still waits without saying why: a
project's own `.opencode` folder, a remote host's opencode, and held and
department-scoped sessions, which have config folders of their own.

### Usage limits

opencode itself publishes no account quota, but OpenCode Go does, through its own usage endpoint: see [Provider-reported usage](#provider-reported-usage-opencode-go) below, which needs no configuration. The ledger meter below is the estimate that stands in when that reading cannot be had, and the only meter for a provider that has no usage endpoint. Go's allowance is documented: each model gets a monthly limit in dollars of usage, metered over three windows — five hours at 20% of it, seven days at 50%, thirty days at 100%. opencode reports every step's cost at the provider's own prices, and hundredfold records every turn's cost with a timestamp (on OpenCode 2 in `run` mode, read back from opencode once the turn ends; see [Cost of a turn on OpenCode 2](#cost-of-a-turn-on-opencode-2-run-mode)), so hundredfold can meter its own opencode spend against those windows:

```yaml
engines:
  opencode:
    model: opencode-go/deepseek-v4.1-flash
    usageLimits:
      monthlyUsd:
        opencode-go/*: 60                  # every Go model not named below
        opencode-go/deepseek-v4-pro: 15    # an exact id beats its provider's wildcard
```

Take the numbers from the Go pricing table for the models you use. A model that matches no key is not metered: pay-per-token providers such as OpenRouter have no window to run out of.

With that set, the Engines page and `hundredfold limits` show opencode's windows for the engine's default model. `hundredfold limits`, `GET /api/engine-limits` and the Engines page also list a bucket per metered model. If the default model matches no allowance, opencode reads as unsupported with the reason, because nothing configured can speak for the engine's default; other metered models still count (below).

**Exhaustion is per provider.** When a window of **any** metered model is fully spent, the meter records `opencode/<provider>` as **exhausted until the moment the ledger says it reopens**, stamped with the model that spent it. When several models or windows of one provider are spent, the latest reopening applies. The meter never writes the engine-wide `opencode` key: one provider running dry must not mark every other provider out. The top-level `windows` of the engine's snapshot stay the default model's, for display only. The record is the same kind a spent Claude window writes, and it is read the same way:

- A new session whose engine is only a preference (an agent's configured `engine: opencode`, not one named in the request) starts on the first healthy link of its chain. An agent who pins no model is keyed by the provider of `engines.opencode.model`, which is the model its session runs on; the session's own model stays unpinned.
- A mid-turn rate-limit fallback from another engine (for example `engines.claude.fallback: [opencode]`) skips an exhausted opencode link for the next healthy member of its chain.

**A provider's own refusal outranks the meter.** The ledger does not see the provider's own meter. If a refusal recorded from the provider itself (a quota, sign-in or model-access failure) already holds `opencode/<provider>`, the meter neither clears nor shortens it. It replaces only a record it wrote itself, a degraded one, or a quota refusal that ends sooner than the reopening it computed.

### Provider-reported usage (OpenCode Go)

For OpenCode Go and any account that clones it (`base: opencode-go`), the gateway asks the provider what the plan has really used, instead of trusting its own ledger (which sees only the turns hundredfold ran, and records $0 for a run-mode turn on opencode 2.x). It calls `GET https://opencode.ai/inference/go/v1/usage` with the Go key as a bearer token, and the provider answers a percentage and a reset time for each of three meters: `rolling` (shown as 5h), `weekly` (7d) and `monthly` (30d), each with a `status` of `ok` or `rate-limited`. The provider reports percentages, not dollars.

- **Which key:** an alias account uses the key its `keyEnv` variable holds. The built-in `opencode-go` provider uses the credential opencode itself stored (its database on 2.x, `auth.json` on 1.x). The key is only ever sent to the provider as that header: it is never logged, cached by value, or put in an API response, the CLI or the page.
- **Which providers:** every declared Go account, and the built-in provider when the engine's model (the configured one, else the model registry's default) or an opencode agent's model runs on it. A provider only an agent is pinned to, with no declared account, is read for engine health but has no card of its own. Other providers have no usage endpoint and keep the ledger meter.
- **What shows:** the Engines page and `hundredfold limits` show the provider's windows on the account's card (or the engine's own card when no account covers the provider), and `GET /api/engine-limits` carries them as `providerUsage` (`{ status, windows, fetchedAt, ... }`) on the engine and on each `accounts.opencode` entry. When `usageLimits.monthlyUsd` also names an allowance for the provider's wildcard (`<provider>/*`), the response adds `monthlyLimitUsd`, `consumedUsd` and `remainingUsd` for the month; with no allowance configured there are no dollar figures to invent.
- **When there is no reading:** `providerUsage.status` is `unavailable` with a fixed `unavailable.code` (`no-key`, `key-expired` for a 401 `api_key_expired` (a new key is needed from the OpenCode console; signing in again does not renew it), `unauthorized` for any other 401, `no-subscription` or `forbidden` for a 403, `rate-limited`, `http-error`, `network`, `timeout`, `bad-response`) and a message. The card says "Usage unavailable" with that reason and never a 0%. The ledger's estimate, if one is configured, stays on the card, named as a local estimate. The one exception is the Engines page (and `GET /api/engine-limits`) after an earlier good reading: a `rate-limited`, `http-error`, `network` or `timeout` read keeps those figures on the card, marked out of date, instead of saying "Usage unavailable".
- **Freshness:** a reading is reused for 60 seconds (a failure for 30), and concurrent reads share one request, so page loads and the background refresh do not hammer the provider. The Engines page's refresh button (`POST /api/engine-limits/refresh`) asks again.
- **Health, without double counting:** where the provider answered, its windows replace that provider's ledger buckets when the meter writes engine health, so the same spend is never counted twice. A window the provider reports as `rate-limited` (or at 100%) holds `opencode/<provider>` out until the reset the provider gave. Where it did not answer, the ledger meter writes health exactly as before.

### Provider-reported spend (OpenRouter)

OpenRouter meters money, not a plan's windows, so it is read the same way as OpenCode Go (a `providerUsage` on the engine and on each `accounts.opencode` entry, the same freshness, the same "did not answer" handling) but reports dollars. The gateway calls `GET https://openrouter.ai/api/v1/key` (what the key has spent, and its own spending limit if one is set) and `GET https://openrouter.ai/api/v1/credits` (the account's credits bought and used) with the key as a bearer token.

- **Which key:** an alias account (`base: openrouter`) uses the key its `keyEnv` variable holds. The built-in `openrouter` provider uses the credential opencode stored for it, else `OPENROUTER_API_KEY` in the gateway's environment. The key goes only into the request header, as for Go.
- **Which providers:** every declared OpenRouter account, and the built-in provider when the engine's model or an opencode agent's model runs on it. With none of those, OpenRouter is not read and nothing about it is shown.
- **What shows:** a card with the credit left, what has been used of the credits bought, and what this key has spent (and what is left of its own limit, when it has one). With no account declared for the key, the opencode engine's own card carries it and is named OpenRouter, also when the default model is on another provider and only an agent runs on OpenRouter (the default provider's own reading keeps that card when no account covers it). `providerUsage.credit` is `{ keyUsedUsd, keyLimitUsd?, keyRemainingUsd?, totalUsd?, usedUsd?, remainingUsd? }`, with `windows` empty; `hundredfold limits` prints the same figures. The credits read is optional: when OpenRouter refuses it, the key's own figures stand alone.
- **When there is no reading:** `unavailable` with a fixed code (`no-key`, `unauthorized`, `forbidden`, `rate-limited`, `http-error`, `network`, `timeout`, `bad-response`), never a spend of $0.
- **Health:** a dollar reading has no window to feed the health meter, so OpenRouter's ledger buckets stay what the meter reads.

### Limits per account

A declared account (`engines.opencode.accounts`, see [the design](../design/opencode-accounts.md)) names its provider, so it has an allowance and an exhaustion of its own:

```yaml
engines:
  opencode:
    usageLimits:
      monthlyUsd:
        opencode-go/*: 60              # the stock provider, and the base's allowance for accounts with no limits
    accounts:
      go-b:
        provider: opencode-go-b
        base: opencode-go
        keyEnv: OPENCODE_GO_B_API_KEY
        usageLimits:
          monthlyUsd: { "*": 100, mimo-v2.6-pro: 15 }   # model ids without the provider; an exact id beats *
      go-c:
        provider: opencode-go-c
        base: opencode-go
        keyEnv: GO_C_API_KEY                   # no usageLimits: inherits opencode-go/* above
```

- An account's `monthlyUsd` meters `<provider>/<model>`: an exact model beats `*`.
- An account with no `usageLimits` inherits the engine-level `<base>/<model>` key, then `<base>/*`.
- The engine-level keys still meter any provider directly, an account's alias included (`opencode-go-b/*: 100` works too).
- Spend is already recorded as `provider/model`, so the ledger separates accounts as it is, and a spent window of one account records `opencode/<its provider>` and no other.

`GET /api/engine-limits` carries `accounts.opencode`, one entry per declared account (built-in providers included): its label, provider, `base`, the key variable's **name** (`keyEnv`, never its value) and whether it is set (`keySet`), a bucket per metered model with its 5h/7d/30d windows, the agents whose own model is on that provider, `exhausted` while health holds the provider, `nextTryAt` (the record's `recheckAt`, else its `until`), and `problems`. `hundredfold limits` prints a card for each, Claude's accounts included.

The reading refreshes with the engine-health refresh (every 15 minutes) and whenever the Engines page or `hundredfold limits` reads it.

What the meter does not see:

- **opencode used by hand**, outside hundredfold. Only turns hundredfold ran are in the ledger.
- **A turn whose cost could not be read.** On OpenCode 2 in `run` mode a failed read leaves the turn at what its stream carried, which may be nothing, so its spend is missing from the ledger (the gateway log says so).
- **Session titles.** The one short call opencode makes to title a new session is not on a message, so it is not in the ledger.
- **Which model opencode picked for itself.** A turn is charged to the model hundredfold handed opencode, fixed when the turn is recorded, so changing `engines.opencode.model` later does not move old spend. A turn run with no model at all (neither the session nor `engines.opencode.model` names one, so opencode used its own default) is charged to whatever the default is when it is read.
- **The provider's own clock.** Windows are treated as trailing. That is exact if Go's windows roll, and conservative if they are anchored at first use.
- **A per-model health record.** Health is one record per provider, not per model. A spent window of one model marks its whole provider out, although the provider's other models may still have allowance: Go meters each model, and routing is per provider.

### Accounts

Several subscriptions to one opencode provider (two OpenCode Go workspaces, say) are declared as named accounts. Each account becomes its own opencode provider id, so a chain link or a session can name `opencode-go-b/deepseek-v4.1-flash` beside `opencode-go/deepseek-v4.1-flash` and each is billed to its own key. Design and the findings behind it: [design/opencode-accounts.md](../design/opencode-accounts.md).

```yaml
engines:
  opencode:
    accounts:
      go-b:                                  # a name: [A-Za-z0-9][A-Za-z0-9._-]*
        provider: opencode-go-b              # the provider id chains name: opencode-go-b/<model>
        base: opencode-go                    # clone this provider's endpoints, SDKs, prices and limits
        keyEnv: OPENCODE_GO_B_API_KEY        # the variable holding this account's key, in the gateway's environment
        label: Go (second workspace)         # optional display name
        models: [deepseek-v4.1-flash]        # optional subset of the base's models; default all
```

- **No key in config.** `keyEnv` names a variable; an inline `apiKey`, `key` or `token` is refused. Put the key in the gateway's environment (the service unit, or the shell that starts it). A `keyEnv` is refused at load when it is a variable the gateway or opencode reads (`OPENCODE`, `OPENCODE_API_KEY`, `OPENCODE_PID`, `OPENCODE_CONFIG*`, `OPENCODE_PURE`, `OPENCODE_SERVER_*`, `OPENCODE_DISABLE_*`, `HUNDREDFOLD_*`, `HUNDREDFOLD_*`, the loader, XDG and ssh families, common process variables), a provider's standard key variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and the like), or one that config.yaml expands elsewhere as `${VAR}`: the gateway removes an account's key variable from every other process, so those would be withheld from their readers.
- **How the key reaches opencode.** The staged opencode config holds only `{env:<keyEnv>}`. A local process is started with the variable set from the gateway's environment; a remote host gets it through a 0600 `account-keys.sh` of its own in the session's staged home, sourced only by the remote `run` and `serve` commands (never by the terminal view's `opencode attach`, which holds no key), and never on the `ssh` command line. In server mode the warm server restarts when an account's key, provider id or model list changes (its fingerprint holds a short hash of the key, never the key). If the variable is unset the block is still staged and the turn fails as an authentication error, so the chain moves on; `hundredfold doctor` names the variable.
- **No other process sees the key.** When the config loads, the gateway moves each declared account's `keyEnv` out of its own environment and keeps the value in memory. No process it starts inherits the variable: other engines (claude, codex, pi and the rest), model discovery and limit probes, MCP and tool children, hooks, `ssh`, `git`, `gh`, the `opencode --version` probe and opencode's own discovery. Only the opencode processes that serve a session's reachable accounts are given the key, and a gateway that starts its own successor (`hundredfold start`, `hundredfold restart`) hands the keys on to it. An account a config reload removes is forgotten: its key reaches no process, the successor included. `hundredfold restart` run where the key is in neither the shell's environment nor the gateway's memory (from inside a session, say) warns that the restarted gateway will run without it; restart with `POST /api/system/restart` (the running gateway keeps its keys) or from the operator's shell instead.
- **opencode's MCP servers do not get it either.** opencode hands its whole environment to each MCP server it launches, so the gateway sets `HUNDREDFOLD_SCRUB_ENV` (a comma list of every declared `keyEnv`, names only) on every opencode process it starts, local or remote, and the launchers a staged MCP server goes through (`scrub-entry.js` for third-party servers, `server-entry.js` for the built-in hundredfold server) delete those names, and the list itself, before they run. The same two launchers always drop `OPENCODE_SERVER_PASSWORD` too, the basic-auth password of the session's `opencode serve`, whether or not any account is declared: an MCP server is a client of neither the server nor its API, and with it could drive the session's server. A remote host runs the launchers of its own install, so it needs the same upgrade. Like the keys, the password is not hidden from an MCP server that opencode launches from its own config (the operator's opencode config, or a project's `opencode.json`), which never goes through the launchers, nor from the session's own shell tool. Two limits are inherent. The session's own shell tool runs as opencode does, so a command a model runs there can read the key (opencode needs it to call the provider). And `/proc/<gateway pid>/environ` shows the gateway's start environment, the keys included, to every process of the same OS user, as for every gateway secret. The child-env deny list drops the same names as a second guard. A key is read once at startup, so a rotated key needs a gateway restart; `hundredfold doctor` and `hundredfold limits` read their own environment. `keyEnv` cannot name a variable another process needs, since the gateway removes an account's key variable from every other process it starts. The config is refused at load for a common process variable (`PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `TERM`, `TMPDIR`, `PWD`, `NODE_OPTIONS`, `NODE_PATH`, or anything starting `LD_`, `DYLD_`, `XDG_` or `SSH_`), a name opencode or the gateway reads itself (`OPENCODE`, `OPENCODE_PID`, `OPENCODE_API_KEY`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_PURE`, anything starting `OPENCODE_SERVER_` or `OPENCODE_DISABLE_`, and any `HUNDREDFOLD_*` or `HUNDREDFOLD_*` name), a provider's standard key variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`) and a variable config.yaml expands elsewhere as `${VAR}` or `$VAR`. Give each account a variable of its own, such as `OPENCODE_GO_B_API_KEY`.
- **Where models come from.** Discovery keeps each base model's SDK, endpoint, price, limits and effort variants (never a credential), and the account's models are the base's, cut to `models` when given. They appear in the model pickers and chains as `<provider>/<model>` with the base's label, context window and effort levels. `GET /api/engines` marks them with `account`. A built-in provider declared without `base` adds no models of its own. An account added to config is cloned at the next model refresh (a config reload starts one).
- **Cost is carried over.** Without a `cost` an alias turn is recorded at $0, so the staged block gives each model the base's price (`input`, `output`, `cache_read`, `cache_write`, in USD per million tokens). If the base lists tiered prices only the first tier is used.
- **The 1.x limit.** OpenCode 1.x sends every model of a provider to the provider's one endpoint, ignoring a per-model endpoint, while Go serves models on several (openai-compatible, anthropic, google). On a 1.x binary (local, or on a remote host) an account therefore serves only the models on its main endpoint (the one most of its models use); the others are left out of the staged block. When the local binary is 1.x, they are also left out of the model registry: pickers do not offer them and a chain link to one is skipped as `model-not-served`. A turn whose own model is one of them (the session's model, or a remote host's 1.x) fails before opencode is launched, saying `<model> is not served by account "<name>" on OpenCode 1.x (models on another endpoint need OpenCode 2)`, instead of the `UnknownError: Unexpected server error` OpenCode 1.19 gives after a few seconds. That failure is read as model access: the turn hops to the next link of its chain, and that model alone is held out for the re-probe interval (other models of the account are still tried). OpenCode 2.x honours a per-model SDK and endpoint, so every model is served. `hundredfold doctor` lists the models a 1.x local binary leaves out.
- **`hundredfold doctor`** also prints each account's problems that need the catalogue or the environment (the base missing from opencode's catalogue, a provider id that collides with one in it, a `models` entry that is not the base's, `keyEnv` unset), and every chain link that names a model its account does not serve, an account with no key, or a provider that is neither an account's nor in opencode's catalogue. `GET /api/fallback-chains` reports the same under each chain's `problems`. These are advisory: the catalogue is not known when the config loads, so a chain is never refused for them.
- **`hundredfold doctor` reads its own environment.** It checks `keyEnv` against the environment of the shell running `hundredfold doctor`, not the gateway's, so a key that lives only in the gateway's service unit shows as unset there. `/api/fallback-chains` checks the gateway's own.
- **A session gets only the accounts its chain reaches.** Each key belongs to its own workspace, so a session's opencode processes (and a remote host's keys file) get the block and key of an account only when that account's provider is the provider of the session's own model, of a model on an opencode link in its resolved chain (its agent's, its account's or its engine's chain, or a stored per-session fallback target), or of the model the turn runs on. A session whose chain reaches no account gets no account block and no key. A server's fingerprint carries the accounts it was started with, so a chain change that adds an account restarts the server at the next turn.
- **Conversations carry over.** All accounts share one opencode data directory, so a hop from `opencode-go/x` to `opencode-go-b/x` is the same thread on another model.

### Account groups

Declared accounts can be balanced: a `{ group: [...] }` entry at the head of an opencode agent's `fallback` or of `engines.opencode.fallback` holds accounts by `profile`, and each new opencode session is spread across them in proportion to each account's headroom instead of always billing the first.

```yaml
engines:
  opencode:
    model: opencode-go/glm-5
    accounts:
      go-a: { provider: opencode-go }                  # the built-in provider, declared so a group can name it
      go-b: { provider: opencode-go-b, base: opencode-go, keyEnv: OPENCODE_GO_B_API_KEY }
    fallback:
      - group:
          - { engine: opencode, profile: go-a }
          - { engine: opencode, profile: go-b }
```

- A member is `engine: opencode` with `profile` naming a declared account, never a model. A member stands for the session's own model key on its provider: for a session on `opencode-go/glm-5`, `go-b` is `opencode-go-b/glm-5`, and an account that does not serve the key is skipped for that session.
- The headroom is read from a usage history per account (`opencode/<provider>`), which the engine-health refresh appends to every fifteen minutes from OpenCode Go's own meter, or from the turn ledger when an account has `usageLimits` and the meter did not answer. An account with no reading counts as unknown. The provider meter is the reading to rely on: OpenCode 2.x `run` mode records turns at $0 in the ledger, so a ledger-only account reads as full headroom.
- A subject whose model's provider is not a declared account is never balanced: declare the built-in provider (`go-a` above) to include it.
- `GET /api/fallback-chains` shows `startPick` for such a subject. The rules, the refusals and the sentences are in [fallback chains](fallback-chains.md#opencode-account-groups).

### Failure classes

A provider call that fails is read from opencode's own error, `{type, message, status}`, which both the `run` and server transports put into the turn's error text as `<type>: <message> (HTTP <status>)`. The type and status decide the class; the prose patterns the gateway uses for every engine apply only to an error that carries no `provider.*` type. Each class is held against what it is about, so the next turn, and any new session that takes its engine from its agent's default (a session that names its engine or model keeps what it named), skips it **without sending it a request**:

| What opencode says | Class | Held against | Until |
|---|---|---|---|
| `provider.quota`, HTTP 402 (`Insufficient account funds`, `Insufficient balance. Top up…`) | `quota` | the provider (`opencode/<provider>`) | the re-probe interval |
| HTTP 429 `usage limit exceeded` | `quota` | the provider | the reset it states, else the re-probe interval |
| `provider.auth`, HTTP 401 (`This API key has expired`) | `auth` | the provider, as signed out | the credential changes (see below) |
| `provider.auth`, HTTP 403 (`Model access is disabled`, a region opt-in refusal, or a bare `Forbidden`; a 403 whose message names the key, such as `Invalid API key`, reads as a 401) | `model-access` | that one model (`opencode/<provider>/<model>`) | the re-probe interval |
| `provider.no-route` (`Model unavailable: <model>`, with or without a status): the provider has no route to the model for this key | `model-access` | that one model | the re-probe interval |

Every class also hops the turn along the session's fallback chain. A dead key and an unavailable model never park a session to wait, since no clock fixes them: with no link left the turn fails with the provider's own words, as a spent balance does.

A 402 holds the provider only when it is a **subscription provider**. That is `opencode-go` unless `engines.opencode.subscriptionProviders` names others (the list replaces the default). A pay-as-you-go provider's 402 is a balance nobody will top up on a timer, and keeps its billing handling: it hops the turn and records nothing that routing reads. The usage ledger is not consulted for a 402: it cannot say when the provider's own meter clears, and a transient 402 has been seen to clear within an hour while the ledger showed the account far below its windows.

```yaml
engines:
  opencode:
    subscriptionProviders: [opencode-go]   # default; providers whose 402 is a spent allowance
    reprobeMinutes: 60                     # default; how long a spent provider or an unavailable model is held out
```

A signed-out provider is held until its stored credential is replaced, not for a time, or until a turn the provider serves shows the key works again. The gateway notes an opaque identity of the credential (never the key) with the record and compares it on every read; a changed or unreadable credential ends the hold. Where the credential cannot be read (a turn on a remote host, or no stored credential found) the hold lasts 24 hours, so a wrong verdict heals by itself. A bare `Forbidden` does not say whether the key or the model is refused, so it is held against the model: if the key is in fact dead, each of the provider's models is held in turn, each for the re-probe interval, rather than the whole provider being held until the key changes.

**Accounts.** The classes above apply to a declared account as to any provider, under its own provider id (`opencode/opencode-go-b`, `opencode/opencode-go-b/<model>`):
- **Which accounts are subscriptions.** An account counts as a subscription provider when its `base` is one (`go-b` with `base: opencode-go` is, with no extra setting), and a built-in account is its own provider, so the list answers for it. An alias of a pay-as-you-go base is not: its 402 keeps its billing handling.
- **A dead key clears when the key changes.** An alias account's `auth` record carries a short sha256 of the key the gateway holds for it (never the key), compared on every read. Putting a different key in the account's variable and restarting the gateway reads the record as cleared. Only a process that holds the key variable can compare it: `hundredfold limits` and `hundredfold doctor` run from a shell without the variable keep showing the hold, and the gateway's reading decides. A failure recorded while the key variable was unset has no identity to compare and is held for 24 hours; after setting the key, run `hundredfold limits --clear opencode/<provider>` to end it at once. A built-in account is compared by opencode's stored credential, as above.
- **The account's card says why it is out.** `GET /api/engine-limits` gives each entry of `accounts.opencode` a `lastFailure` (`{class, at, reason?}`, the class being `quota`, `auth` or `model-access`) taken from the newest hold in force on the account's provider or one of its models that the gateway's own sessions see (a hold another machine's turn recorded is not shown), next to `exhausted` and `nextTryAt`. It is absent when nothing holds the account, and it never carries the credential's identity. `hundredfold limits` and the Engines page show it.

Every hold is about the machine whose turn hit it, the gateway included: each host signs opencode in with its own key, so its allowance, its key and the models its account may use are its own. A hold names its host and is read only by sessions that run there, so a dead key, a spent allowance or a refused model on the gateway does not hold a remote agent off the provider, and one on a remote host does not hold the gateway's sessions off it. A served turn ends a hold only on the machine it is about: a turn served on a remote host ends that host's holds and none of the gateway's. A remote host's dead key is otherwise held for its full 24 hours, since the gateway cannot read that host's credential. One provider (or model) has one record, so the newest machine's hold replaces another machine's on the same key. `hundredfold limits --clear opencode/<provider>` (or `opencode/<provider>/<model>`) ends any hold at once, and `hundredfold doctor` lists a signed-out provider as an action to take.

---

## Invocation contract

```
opencode run --format json --dangerously-skip-permissions \
  [-m provider/model] [-s <session>]
```

On OpenCode 2 the command also has `--standalone`, `PWD` is set to the session's folder (`run` takes the folder it works in from
`PWD`, which otherwise says where the gateway was started), and a turn with MCP servers is started through a launcher, below.

The prompt goes on **stdin**, never argv: `run` takes its message as trailing positionals, so a prompt beginning with a dash would be read as a flag, and a long one would run into `ARG_MAX`.

opencode emits one JSON event per stdout line:

| event | what hundredfold takes from it |
| --- | --- |
| `step_start` | nothing — a model round trip began |
| `tool_use` | `part.tool`, `part.callID`, `part.state` → the live tool view |
| `text` | `part.text` → the answer (the last text part wins) |
| `step_finish` | `part.tokens`, `part.cost` → accounting |
| `error` | `error.name` + `error.data.message` → the turn's error |

Two things about that table are easy to get wrong and are worth stating plainly:

- **A turn is several steps.** One `step_finish` arrives per model round trip, and its `tokens` and `cost` are for that step alone. Cost is summed across the turn; the context reading is the last step's `input + cache.read + cache.write`, because that is how full the window is now.
- **Failures arrive on stdout as JSON**, not on stderr, and the process exits 1. An engine that reads only the exit code and stderr reports a turn that produced nothing, with no reason attached.
- **`run` prints a text part once, when it is complete**, so a `run` turn's answer shows in one step at the end; there is nothing earlier to show. Server mode streams the words as they are written (see *Words as they are written* below).

#### Cost of a turn on OpenCode 2 (`run` mode)

OpenCode 2's stream is not 1.x's. It sends a `step_finish` for a step that ended on a tool call and none for the step that answers, so a turn with no tool call streams no cost at all, and one with tool calls streams all but the last step's. opencode records the cost on every assistant message, and that is what server mode reads.

So after a 2.x `run` turn's process has exited, Hundredfold asks the same binary for the session's newest assistant messages (`opencode api --standalone session.message.list`, on the local machine or over ssh on the host the turn ran on) and sums the cost of the messages from the turn's first (the first message id its stream named) to the newest. That sum **replaces** what the stream carried; it is not added to it. A resumed session is charged only for the turn's own messages, not for the history it carries.

- **The turn is never failed for its bill.** If the call fails or times out (20 s), or does not list the turn's first message, the turn keeps the cost its stream carried, and a warning is logged. A turn whose stream named no message (it failed before its first step) reads nothing.
- **A turn that errored after a step ran is still charged**, as it is on 1.x.
- **What it does not count:** the session title opencode generates on a session's first turn is billed by the provider but is not on an assistant message, so it is in neither this sum nor server mode's. It is a short call made once per session.
- **1.x is unchanged**: its stream carries the cost, and nothing extra is run. So is server mode, which reads the cost from the message.

### Sessions and resume

opencode assigns the session id (`ses_…`) and reports it on every event, including the `error` one. Hundredfold captures it as `EngineResult.sessionId` and continues the conversation with `-s` on the next turn — the same contract codex uses, and the opposite of Pi, whose session id is hundredfold's own.

### Permissions

`--dangerously-skip-permissions` is the only approval lever hundredfold pulls. It auto-approves everything **not explicitly denied**, so an operator who denied `bash` in their own opencode config keeps that deny. Hundredfold deliberately does not write a `permission` block into the staged config, which would silently take that away.

---

## The company toolset (MCP)

opencode reads a real MCP config, which makes this the cheapest wiring of any engine here — no generated extension module (Pi), no config dialect of its own (Claude). Hundredfold projects the session's already-resolved server set into opencode's `mcp` block and points the CLI at it with `OPENCODE_CONFIG`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "hundredfold": {
      "type": "local",
      "command": ["/usr/bin/node", "/…/server.js", "--home", "/…/.hundredfold"],
      "environment": { "HUNDREDFOLD_SESSION_ID": "…", "HUNDREDFOLD_SESSION_CAPABILITY": "…" },
      "enabled": true
    }
  }
}
```

The file is written mode 0600 under `$HUNDREDFOLD_HOME/tmp/opencode/<session>/` and removed when the turn settles. It carries the session's capability because opencode launches the server as a real subprocess with that `environment` — the same place Claude's staged `mcp.json` carries it. The gateway **bearer** is not in it: the built-in server resolves that from `<HUNDREDFOLD_HOME>/gateway.json`.

`OPENCODE_CONFIG` **merges** with the operator's own config rather than replacing it, so this file carries only what hundredfold adds.

A session with no MCP servers stages no file and sets no `OPENCODE_CONFIG` at all — opencode's own config on that machine is left entirely alone.

**On OpenCode 2** the file is staged in 2.x's own shape. A 1.x-shaped file
still loads, but 2.x then offers MCP tools only through its "Code Mode": one
`execute` tool that runs code against them. The model would never see
`hundredfold_*` tools, and a confined walk agent would be left with none. Only the
native shape takes the per-server switch that turns that off:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": { "servers": { "hundredfold": { "type": "local", "command": ["…"], "environment": { "…": "…" }, "codemode": false } } },
  "agents": { "hundredfold-walk": { "mode": "primary", "permissions": [{ "action": "*", "resource": "*", "effect": "deny" }, { "action": "hundredfold_walk_board", "resource": "*", "effect": "allow" }] } }
}
```

2.x also connects MCP servers lazily, on the first request that asks about
them. So a server is handed to its first turn only once `GET /api/mcp` shows
the staged servers connected, plus one second: a session created straight
after `connected` could still miss their tools. A server that does not
connect within the bootstrap budget is logged (`MCP server(s) not
connected`), and the turn runs without its tools.

### MCP tools in `run` mode (OpenCode 2)

2.x builds each model request from the tools registered at that moment, and `run` sends the prompt without waiting for MCP
servers; 1.x waits for them itself. A plugin cannot hold it back: once a plugin's package is cached, its `setup` runs before the
MCP servers are even registered. So the gateway starts such a turn through `assets/opencode/run-with-tools.mjs`, which:

1. starts a private `opencode serve` on the loopback with a one-off password;
2. waits until the staged servers have connected for the folder the turn works in (a resumed session keeps the folder it was made
   in), plus one second, as server mode does;
3. runs the same command with `--server` in place of `--standalone`, passing stdin, stdout and the exit code through;
4. stops the server.

A warm turn takes about a second longer for it. A server that fails to connect costs its tools; one still `pending` after 30
seconds no longer holds the turn, nor does one that is still not listed 15 seconds after the server's first answer (its list starts
out empty). A 5xx is a server still booting; a 4xx for the folder means it is gone. A server that exits before it is ready is
started again, twice at most: several starting together in a new home race to create the database, and the losers exit. If `opencode serve`
still does not answer, the command runs as before, with `--standalone`.
The password is in the environment of the turn's own shell tool and of MCP servers that opencode launches from its own config, as
in server mode. A remote host is sent its own copy of the script, so its `hundredfold` install does not matter.

Not covered: a gateway running on Windows (a kill would not reach the launcher's children), and a turn whose `cliFlags` choose a
server (`--server`, `--no-standalone`).

---

## Remote agents

opencode is one of the four engines that can relocate a turn to another machine over SSH (`REMOTE_ENGINE_NAMES`), alongside Claude Code, Pi and Muse Code. See [remote-execution.md](remote-execution.md) for the whole picture; the opencode-specific parts:

- The prerequisite on the remote host is `opencode` on the **non-interactive** PATH, signed in there. `hundredfold remote status` reports which binary it found.
- No remote tty (`ssh -T`). opencode's stdout is a JSON stream hundredfold parses line by line, and a tty would fold the remote stderr into it.
- **Nothing relocates opencode's data directory.** Its session store and its `auth.json` sit side by side under the remote user's home, so moving the store would take the login with it and every turn would start unauthenticated. opencode generates its own session ids, so sessions sharing that one store cannot collide the way Pi's would — which is why there is no opencode equivalent of Pi's staged `--session-dir`.
- `OPENCODE_DISABLE_AUTOUPDATE=1` is set on every turn, local and remote: a self-upgrade between two turns of one session would swap the binary under a conversation opencode is still holding in its own store.
- **Provider keys in the remote login environment are left alone** (except for a [department-scoped](#department-scoped-agents) agent, which is cut off from them). This is deliberate, and the opposite of the Claude engine's rule: Claude Code runs on subscription auth, where an inherited `ANTHROPIC_API_KEY` would silently move the session onto metered billing, so it is stripped. opencode drives whichever provider the operator authenticated on that machine, and for a key-authenticated provider an inherited key is how it works at all. Only the markers that tell a nested CLI it is running inside another agent are stripped (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `HUNDREDFOLD_HOME_IDENTITY`, `HUNDREDFOLD_TAKE_PORT`).
- **Attachments** on a remote turn are named by the path the session's staged home gives them (`shared/remote-attachments.ts`), as for Pi and remote Claude. A department-scoped agent gets copies sent into the session's own home before the turn (see [remote execution](remote-execution.md#department-scoped-agents)).

---

## Department-scoped agents

An agent in a `scoped` or `dedicated` department may run on `claude` or `opencode`, and on no other engine. The org load, a new session, an engine switch and a Todo's engine override refuse any other engine with a reason that names both. Full design: `specs/005-department-scoping/` (FR-026, FR-026a, FR-020b); the department side is in the instance's `docs/org.md`.

- **Requirements.** OpenCode 2 at **2.0.32 or newer** (the release whose loader this was verified against) and `engines.opencode.mode: server`. The agent still loads without them; its turns are refused with the reason, and no scoped turn ever runs as a plain `opencode run`. While the mode is not `server`, a new session, an engine switch and a Todo's engine override naming opencode are refused too, and a fallback chain passes an opencode link over (`scoped`). `hundredfold doctor` reports each problem under the scoped opencode agents. A remote host needs opencode 2.0.32 or newer as well: its version is read from the host's facts before anything is staged there. A Windows gateway runs no scoped opencode session of its own, because the session's private folders rely on POSIX file modes, which Windows does not have (macOS is allowed, though the confinement has only been verified on Linux): a new session, an engine switch, a Todo's engine override and a turn are refused with that reason, a fallback chain passes the link over, and `doctor` names it; an agent with a `remoteHost` is not affected.
- **What the session sees.** Only the stage directory's `CLAUDE.md`, the department's listed skills (and those opencode ships inside itself; the staged config denies every other skill, however late it loads) and its MCP servers: `hundredfold` plus the department's `mcp` list, confined to the department as for a Claude session. The stage directory is unchanged; its `CLAUDE.md` and `.claude/skills` are named by absolute path in the server's staged config (`instructions`, `skills`), never found by discovery.
- **Discovery is off.** The server starts with project-config and Claude Code discovery switched off, a per-session config home that links the real one's entries except an empty `opencode` folder (so `git` and `gh` keep their configuration), and an empty opencode home, so nothing in `~/.claude`, `~/.agents`, the system folder or the stage directory's ancestors loads. Inherited `OPENCODE_CONFIG*` and permission variables are dropped. The folders live under a private (0700) per-user folder in the temporary directory, and the session is refused if that folder is not a real folder owned by the gateway's user.
- **Read-back, failing closed.** Before each turn and each composer message the gateway reads from the server its MCP servers, skills, configuration sources and plugins, and refuses the turn and stops the server if any is outside the department's set. The one thing the server does not report is the instruction files in the model's prompt; those rest on the switches above and the version floor. On 2.6 a signed-in Console organisation is listed as a configuration source with no path, and refuses the session. What arrives during a turn is found before the next one.
- **Shared state.** `HOME` and `XDG_DATA_HOME` stay the real ones, so opencode's sign-ins and database are shared with unscoped sessions, as Claude's login is shared with a scoped Claude session.
- **Keys.** The server's environment is cut to the scoped allow-list, so a provider key in the gateway's environment does not reach it. It gets the key of a declared `engines.opencode.accounts` entry only when its session may reach that account (see "A session gets only the accounts its chain reaches" above), plus whatever it is signed in with through opencode. So OpenRouter (or any provider) for a scoped opencode agent is declared as an opencode account, or signed in through opencode; setting `OPENROUTER_API_KEY` in the gateway's environment does nothing for it.
- **Remote hosts.** The same confinement is staged on the host: the config home and empty opencode home are built in the session's home there, the serve command starts from an empty environment holding only the allow-listed names from the remote login's environment (so a provider key in the host's profile reaches nothing), and the read-back runs through the SSH forward before each turn and each composer message. Claude's folder-trust seed and `claudeMdExcludes` do not apply. See [remote execution](remote-execution.md#department-scoped-agents).
- **Fallback chains.** A chain may mix opencode accounts, Claude accounts and models on a provider an opencode account declares (OpenRouter among them), and every link stays scoped: a Claude link runs as a scoped Claude session in the stage directory, an opencode link as above. Links on other engines are passed over as `scoped` ([fallback chains](fallback-chains.md#why-a-link-is-passed-over)).

---

## Held sessions

A held session (a board member's chat with their employee, and that employee's runs) runs on opencode only in server mode, on OpenCode 2, on the gateway's own machine. Its server gets a home and config folder of its own, empty, loads no plugin, and keeps the real `XDG_DATA_HOME`, where the sign-ins are.

- **Read back before each message.** The gateway asks the server what it has loaded (MCP servers, skills, configuration sources and plugins). Anything it did not stage, apart from opencode's own built-in skills and plugins, means the message is not sent: the person is told to try later, the chat stays open, the server is stopped, and the gateway's log says what was found. Then it reads the permissions, as before.
- **An OpenCode Console organisation stops held sessions on OpenCode 2.6.** While opencode is signed in to one, 2.6 loads the organisation's configuration, instructions, skills and MCP servers into every server, a held one among them, so held sessions are refused, even when the organisation's configuration is empty. Run `opencode auth logout` on the gateway's host and give opencode its models through `engines.opencode.accounts`; or put the employee on the `claude` engine. A version of opencode cannot pass its hold check while this is so; the check is tried again later.
- **System configuration counts too.** A system-wide or managed opencode configuration (`/etc/opencode` and its equivalents) is not the gateway's, so it refuses held sessions in the same way.
- **Not covered.** What arrives while a turn is running is found before the next message, not in that turn.

---

## Server mode and the terminal view

```yaml
engines:
  opencode:
    mode: server          # default: run
    server:               # all optional
      maxIdle: 2          # idle warm servers kept per host
      maxIdleByHost:      # per-host override; `local` is the gateway itself,
        local: 1          # anything else is an agent's remoteHost as written
        10.0.0.5: 6
      idleTtlMs: 900000   # an idle server is stopped after 15 minutes
      startTimeoutMs: 30000       # to answer its health check
      bootstrapTimeoutMs: 120000  # then to bootstrap its instance (see below)
```

opencode is client/server: its TUI is a client of an HTTP server with a documented API (`GET /doc` on a running server), and `opencode attach <url>` runs the TUI against a server that is already running. Server mode uses that.

- **One `opencode serve` per Hundredfold session**, bound to `127.0.0.1` on a free port and protected by a random per-server password (`OPENCODE_SERVER_PASSWORD`, HTTP basic auth). It is started with the session's MCP config, exactly as a `run` turn stages it, so the hundredfold tools and the session's identity live in the server.
- **Each turn is sent by the gateway over the server's API.** It subscribes to `/event` (SSE), creates the opencode session (`POST /session`) or resumes the one it has, and posts the prompt with `POST /session/<id>/prompt_async` under a message id it generates (opencode's own id format), passing the model as `{providerID, modelID}` and `--agent` from `cliFlags` if one is set. Each `message.part.updated` / `session.error` event is turned into the line `opencode run --format json` would have printed for it: the same type, sessionID and Part object, minus the `timestamp` field that `run` adds and nothing reads. The same parser reads it, so everything under *Invocation contract* above still holds. The turn ends when its own reply is done: a completed assistant message answering the turn's prompt, with a finish reason other than a tool round trip. That's opencode's own loop-exit condition. The session going idle (`session.status` idle, which is what `run` itself ends on, or `session.idle`) is the fallback, for example after an abort. The turn doesn't wait for the session to go idle, because the session stays busy while anything queued after the turn runs, including someone else's prompt waiting on a permission. Other `cliFlags` are ignored in server mode, with a warning.
- **A turn is its own messages, not the whole session.** Because the prompt is posted under a known message id, the turn counts only replies whose `parentID` is that id, and the sub-sessions those replies spawn. Only their parts become its answer, and only their permission prompts are its to grant. Anything else in the same opencode session belongs to someone else, typically a prompt the operator sent from the terminal. It isn't taken as the turn's answer, and its permission prompts are left for the operator.
- **Why not `opencode run --attach`.** That was the first design. On opencode 1.18.31, the attached client prints `step_start` and exits 0 before the answer arrives whenever the session's directory isn't a git repository. The server itself finishes the turn correctly. This reproduced 5/5 on a remote host in a non-git directory and 0/5 inside a repo, and `--dir` doesn't help. A remote agent's working root (`/srv/agents/main`) is exactly such a directory. The `opencode attach` TUI isn't affected.
- **Approvals** match `opencode run --dangerously-skip-permissions`. A permission the server asks for (`permission.asked`) is granted `once`, and anything the operator explicitly denied in their opencode config is refused by the server without asking. `opencode run` doesn't offer the `question` tool (the model asking the user to choose; verified on 1.18.31), so each server-mode prompt turns it off with `tools: {question: false}`. A question that still arrives from a sub-session is rejected rather than left waiting. All of this applies only to the turn's own replies and the sub-sessions they spawn. A prompt the operator sent in the same session keeps its own approval prompts and questions.
- **A request the operator cancelled is named as cancelled.** A prompt the operator typed in the terminal and then stopped with Esc stays in the session's history, unanswered, and the model reads the next prompt as a follow-up to it. In live runs the next Hundredfold turn's own reply carried an aborted `/etc/hostname` read out in 10 of 11 runs, and since the reply was the turn's own, the turn granted its permission. So before a resumed turn posts, it reads the session's newest 100 messages. If the history ends in operator requests that were cancelled, the prompt carries a first text part, `synthetic: true` (the model reads it; opencode's TUI does not show it as typed), that quotes those requests and says the user cancelled them and they must not be carried out unless the new message asks again. The operator chose telling the model over refusing the turn's permissions or reverting the operator's messages, so permissions are still granted as above. Hundredfold's own prompts are posted with `metadata: {hundredfold: "prompt"}` (opencode stores and returns a text part's metadata; verified on 1.18.32), which is how the walk tells them apart. A request was cancelled when its newest reply was aborted (`MessageAbortedError`), or when it has no reply at all, the session is idle, and it was created before an abort ended, because that Esc dropped it from the queue. A prompt created after the abort, one opencode hasn't picked up yet (that takes up to about 700 ms) or one that failed before replying, wasn't dropped by it. For example, a follow-up the operator typed while the first request waited on a permission; on 1.18.32 the next turn's model carried such a follow-up out in 4/4 runs. A Hundredfold prompt that was aborted or never answered is stepped over, never reported as cancelled: Hundredfold stops its own turns for reasons that aren't the user's (a restart, a timeout). A request that was answered, failed another way, is still running, or (the session busy) waits to run ends the walk. Against real opencode 1.18.32 and `opencode-go/deepseek-v4.1-flash`, with the operator's aborted `/etc/hostname` read in the history: without the notice the next turn read the file in 16/16 probe runs. With it the read happened in 0/26, across three follow-up prompts: the smoke's `Reply with exactly: SMOKE_THREE_OK`, an unrelated question, and a bare `Carry on.`. It is advice to the model, not enforcement. A model that ignores it can still do what was cancelled, with the turn's permissions.
- **A turn that subscribes mid-busy-period.** The stream shows a reply only from its first event onwards, so the same pre-post read also seeds what the turn missed. With the session busy, a reply someone else started that is still running is classed as theirs and as the one running (only when busy: a server killed mid-reply leaves a reply with no completion and no error behind), so an error that ends it (the operator's Esc, an APIError) isn't taken as this turn's. If `/session/status` lists the session as busy, the idle that ends the busy period still ends the turn. An idle only counts once the turn's prompt has been sent: an earlier one ends someone else's busy period. An abort drops every prompt queued behind the one it stops (verified on 1.18.32; the prompt stays in the history with no reply). A turn whose session goes idle with no reply to its prompt at all, and is still not busy, reports `PromptNotRun` rather than a silent empty success.
- **Supported versions: opencode 1.x from 1.18.31, OpenCode 2 from 2.0.28.** Server mode reads the server's own event and message shapes, which is a less stable contract than the CLI's `--format json`. A server older than its API's minimum, or one that reports no version, is refused. So is a major past 2. That host's turns then run in `run` mode for an hour before server mode is retried. Everything in this list describes the 1.x API; [Server mode on OpenCode 2](#server-mode-on-opencode-2) has what differs on 2.x.
- **If the server's API changes, the host degrades to `run` mode instead of dropping events.** When a turn goes idle having translated neither an answer nor an error, Hundredfold reads the session's stored messages. If the answer is there, the stream didn't carry it in a shape Hundredfold recognises: the turn takes its result from the store (same parts, same translation), the host is switched to `run` mode for an hour, and the session's server is stopped. A turn whose `session.idle` never arrives is caught by a 30-second status poll and handled the same way. A store with neither an answer nor an error is not drift: a reply the server left unfinished, with the session idle, fails the turn ("the opencode server ended the turn without a final assistant response", followed by how the reply ended, e.g. `(its reply finished "stop" with 0 output tokens)`, which is what an empty answer from the provider looks like; or "stopped running the turn before its reply finished" when only the status poll saw it end), and the host keeps server mode and its server.
- **Provider errors, retries and fallbacks.** opencode does not give up on a provider at the first error: it retries the request in place, and reports each attempt as a `retry` session status carrying the provider's message (on 1.18.35 and 1.19.0, up to five attempts; then `session.error`, the idle, and the failed reply). Hundredfold keeps that handling: it is what turns a usage limit into the gateway's rate-limit result, which then moves the session along its [fallback chain](fallback-chains.md). opencode does not switch models on its own; if a host's opencode does (a fallback plugin the operator installed), the gateway reports it and `hundredfold fallback migrate-opencode` turns its settings into a chain (see [opencode internal fallback is removed](fallback-chains.md#opencode-internal-fallback-is-removed)). So a turn handles these cases:
  - **A turn waits instead of ending early.** A turn with no text answer does not end at the first idle or finished reply. It waits 2 s. In that time, either of these takes it up again: a newer reply to its prompt, or a retry of its own reply. A turn with its answer ends as before.
  - **Only the turn's own retries count.** A `retry` or busy status belongs to the session, which may be running someone else's prompt. It counts for the turn only while the turn's own reply runs, or before any reply.
  - **A failed turn names the provider's error.** A turn that ends without an answer after a retry leads its error with the provider's message, e.g. `opencode's provider failed: Go usage limit exceeded; the opencode server ended the turn without a final assistant response (…)`. It reads as a usage limit, so the gateway's rate-limit handling applies.
  - **A far-off retry ends the turn.** When opencode's next retry is more than 2 minutes away (a usage window, not a blip) and nothing else happens for 15 s, the turn ends with the provider's words and the retry time as its reset, and the pending retry is aborted on the server. opencode is then recorded as exhausted until that time, the same record as a spent window (see *Usage limits*), even if another provider or model would work.
- **A server lost under a turn fails that turn, not the conversation.** A server stopped mid-turn (idle-cap reaping, a replacement, an ssh drop) ends the turn with an event-stream error. Once the server has accepted the turn's prompt, the session is known to exist, so the failure keeps the session's resume id and the next turn carries on the same opencode session. A resume id the server does not know is still a dead session. `/compact` waits for summarize's answer over a plain HTTP request bounded only by its 15-minute timeout: Node's `fetch` gives up on any response whose headers take more than 300 s, which failed long summaries as `fetch failed`.
- **The terminal view** (the dashboard's CLI toggle, offered only in server mode) is `opencode attach <server> -s <session>` in a PTY; on OpenCode 2, which has no `attach`, it is `opencode --server <server> -s <session>` (the password comes from `OPENCODE_SERVER_PASSWORD` either way). It shows Hundredfold's turns live, because they run in the same server. A terminal opened while a new chat's first turn is starting waits for that turn to create its opencode session, then attaches on it. When a turn names a session the view isn't on (a view that attached with none, or a resume that found its session gone), the attach client is restarted with `-s` on the new session. `POST /tui/select-session` isn't used: opencode delivers it only to TUIs already connected to the server's event stream, and an attach client takes a few seconds to connect (about 3 s on a remote host with 1.18.31, longer over ssh). A client that misses it stays on opencode's home screen while the turn runs unseen.
- **Two ways to type in the CLI view** (see [`cli-terminal.md`](../cli-terminal.md)). The chat composer sends an ordinary message: for opencode that becomes a Hundredfold turn on the session's server, queued, recorded in the Hundredfold transcript and shown live in the TUI. On a desktop the terminal itself is also a real terminal: click it and keys, pastes, the wheel and the mouse go straight to `opencode attach`, so you can scroll opencode's message view, click its controls and drag-select, and type into its own prompt. A prompt typed there runs in the opencode session like one typed in a local TUI; it is **not** copied into the Hundredfold chat (see *Known limits*). Esc is opencode's own interrupt key. Pressed during a Hundredfold turn, it aborts that turn on the server, and the turn ends with opencode's abort error rather than silently.
- **Raw `stdin` frames on `/ws/pty`** (the web client never sends them; it sends `input` frames, which go to the attach client's PTY unchanged; a programmatic client can send `stdin`) go into the session through the server's `prompt_async` API. While a Hundredfold turn is running in that session they are held and sent when the turn ends, so they can't join the turn's busy period. If the terminal closes before the turn ends, held text is not sent, and a warning is logged.
- **Interrupts abort the turn on the server, and are confirmed.** Dropping the connection doesn't stop a turn: the server keeps generating and running tools. An abort that reaches opencode before it has picked the prompt up is also silently lost, and the prompt then runs anyway. On 1.18.31, an abort 0 ms after the post cancelled the prompt, one at 20 ms was lost, and every abort after the session went busy stopped it. The session becomes busy between about 20 and 710 ms after the post. So an interrupt waits for the prompt's POST to finish, then keeps aborting the turn's own session (`POST /session/<id>/abort`) until the session has stayed not-busy for 1.5 seconds, with the turn's reply ended or never started. If that isn't achieved within 15 seconds, the whole server is stopped, which ends its tools too. Only the turn's own session is aborted. An interrupt that arrives while the session's server is still starting is recorded, and the turn then posts nothing.
- **A server is ready once its instance has bootstrapped, not just once it answers health.** `/global/health` answers without an instance. The first request that needs one, including `/event` (opencode sends `server.connected` only after bootstrap), loads the config and plugins for the server's directory. A config directory whose plugins' dependencies aren't installed yet gets them installed first, from npm (`@opencode-ai/plugin`, or an npm plugin not yet cached). On a remote host with opencode 1.18.32, a first `/event` took 5.6–24.5 s in that case, against about 0.2 s once installed. MCP servers are not part of it; they connect lazily. So after the health check the pool opens `/event` once and waits for `server.connected`, up to `bootstrapTimeoutMs`, and the turn's own stream then connects at once within its 15-second budget. Before this, the first turn on a server paid for the bootstrap inside that budget and failed with `the event stream did not connect`. That happened to the first turn after a plugin was added or bumped, or on a host whose opencode cache was new. The ready log line reports how long the bootstrap took. An interrupt that arrives while the server is still bootstrapping ends the turn at once, with nothing posted, and the server carries on starting for the next turn.
- **If the server won't start** (no health answer, a refused version, or a bootstrap past `bootstrapTimeoutMs`), the turn runs as a plain `opencode run` and a warning is logged. The turn doesn't fail.
- **A server is replaced when a turn needs a different one**: a changed MCP set, a different host or cwd, or a different binary. The terminal view never replaces a server; it attaches to whatever the session already has.

**Remote agents.** The server runs on the agent's host, staged the same way a remote `run` turn is. It uses one long-lived `ssh -tt` that holds the reverse tunnel its MCP servers reach the gateway through, plus a `-L` forward on the gateway's loopback for the server's API. Turns, aborts and health checks all go through that forward, so a turn needs no ssh of its own. The terminal view runs `opencode attach` over its own ssh on that host, with no tunnel. The password is written to the session's 0600 env file and never appears on a command line. The server's pid is recorded (`tmp/opencode-server.pid`) so a deliberate stop can end the server and its tools. A dropped link also hangs the server up, because it has a tty.

**Resources.** A warm server is a full opencode process: about 650 MB RSS on a remote host (opencode 1.18.31), plus its MCP servers. An attached terminal adds about 310 MB while it's open. Idle servers are limited per host (`maxIdle` / `maxIdleByHost`) and by age (`idleTtlMs`), and a server on the gateway host also counts toward `engines.claude.maxLivePtys` (see below for which cap applies to which host). A server that is serving a turn or is attached to a terminal is never counted or reaped. A terminal is closed 60 seconds after the last browser socket on it goes away.

**Which idle cap applies to which host.** Idle limits are scoped per host. A running turn or an attached terminal is never counted.

| Process | Gateway host (`local`) | Remote host |
|---|---|---|
| opencode warm server | `server.maxIdleByHost.local` (else `maxIdle`) **and** `engines.claude.maxLivePtys` | `server.maxIdleByHost.<remoteHost>` (else `maxIdle`) only |
| Claude and other interactive PTYs | `engines.claude.maxLivePtys` | `engines.claude.maxLivePtysByHost.<remoteHost>`, else `maxLivePtys` again, counted for that host alone |

The host key is the agent's `remoteHost` exactly as written. `maxLivePtys` (default 8) protects the gateway host's memory, so a remote host's idle processes no longer use it up, and raising a remote host's budget never lets the gateway host hold more local idle processes.

```yaml
engines:
  claude:
    maxLivePtys: 2              # the gateway host: at most 2 idle processes
    maxLivePtysByHost:          # optional; a remote host not listed gets maxLivePtys
      build-box: 6
  opencode:
    server:
      maxIdleByHost:
        build-box: 8            # remote opencode servers: this count alone
```

**Upgrading.** A config with no `maxLivePtysByHost` keeps its limits on the gateway host. What changes is a remote host. Its idle opencode servers no longer count toward `maxLivePtys`, so only `maxIdleByHost` bounds them. Its idle Claude PTYs used to share the one gateway-wide count with everything else; each remote host now has a count of its own (`maxLivePtys` unless `maxLivePtysByHost` names it), so the total across hosts can be higher than before. Set `maxLivePtysByHost` for a remote host to keep it lower.

**Switching back** to `mode: run` stops every warm server before the next turn runs as a plain `opencode run`, so two processes never write one session.

---

## Words as they are written

In server mode the chat shows a turn's text and reasoning while the model writes them, through the same stream deltas a Claude chat uses, so the
operator's live chat and a member's `chat:delta` both follow along. The server sends each part's words in pieces: 1.x as `message.part.delta`
(for the part named by its first `message.part.updated`), 2.x as `session.text.delta` and `session.reasoning.delta`. The turn reads each piece as an
internal `text_chunk` or `reasoning_chunk` line, keyed by the id the part's complete line will carry, and emits it at once: a text chunk as a `text`
delta, a reasoning chunk as `thinking`, never as answer text (a member's socket is sent text and errors only).

The complete part still decides the turn. Its text is the answer, the last text part wins, and chunks change nothing about the turn's end or its accounting. When a part
that was streamed completes, its text goes out as a `text_snapshot`, which replaces what the chat built from the chunks, so the stored message is the same one a
turn without streaming stores; a streamed reasoning part adds nothing when it completes. A turn cut off mid-part keeps only the words shown so far in the
chat, as on Claude.

## Server mode on OpenCode 2

A 2.x server (`/api/*`) is driven by `opencode-v2-turn.ts`. It is the same
contract as on 1.x: one server per session, the same password, ssh forwards,
pool, idle caps and `run` fallback. The 2.x stream is translated into the
same `run`-style lines (`opencode-v2-events.ts`), so answers, tool calls,
accounting and rate-limit handling are as above. The differences, all
verified against 2.0.28 and 2.0.29:

- **Prompting.**
  - The model belongs to the session on 2.x, so a turn that names another model switches it first (`POST /api/session/<id>/model`); `--agent` from `cliFlags` likewise.
  - The prompt goes to `POST /api/session/<id>/prompt` under an id the turn makes, with `delivery: queue`. If the operator's own prompt is running in the session, the turn's waits for it.
- **Ownership.**
  - 2.x names the input each step answers: `session.inbox.delivered` gives the input, and every step event gives its assistant message. The steps after the turn's prompt is delivered are the turn's.
  - An input steered in while the turn runs keeps the turn going. That is what the terminal sends, and what a client gets with no `delivery` at all. 2.x hands it to the running input at its next step, and the model answers both there, so the turn's answer can address it too. Only an input someone else queued after the turn's prompt ends the turn's ownership, and that runs once the turn's reply is done.
  - An execution ends with an explicit outcome: `session.execution.succeeded`, `failed` or `interrupted`. That plays the role of 1.x's idle, with the same short settle wait for a turn that has no text answer yet.
  - The 30-second status poll reads `GET /api/session/active`.
- **Approvals and questions.**
  - A permission asked by one of the turn's steps is answered `once`.
  - Sessions the turn creates deny the `question` tool, which takes it out of the tool list. A question that still arrives (a form) is dismissed.
- **Provider retries.**
  - opencode reports a retry as `session.retry.scheduled {attempt, at, error}`, and the 1.x rules apply: wait, name the provider's error, and give up on a retry more than 2 minutes away.
  - Model fallback is the gateway's ([fallback chains](fallback-chains.md)); a fallback plugin in the host's opencode is reported, not used.
- **Stops.**
  - A turn whose prompt is still waiting in the inbox is taken back out (`DELETE …/inbox/<id>`), and the operator's execution is not touched.
  - Otherwise the session is interrupted (`POST …/interrupt`), and interrupted again until it has stayed idle for 1.5 s. After 15 s the server is stopped instead.
- **What the next turn must say.** 2.x cannot change a delivered message, and each input it delivers, a synthetic one included, gets a model step of its own. So the things a later turn must tell the model are kept in the session's metadata, under `hundredfold`, and put in front of the next prompt's text:
  - a Hundredfold prompt the user stopped;
  - the system prompt again after a compaction.

  Requests the operator cancelled in the terminal are found as on 1.x. On 2.x that means operator prompts delivered into an execution that ended `interrupted`.
- **Compaction.**
  - `/compact` queues 2.x's own compaction (`POST …/compact`) and waits for `session.compaction.ended`, or `failed`, which is the turn's error.
  - It uses the turn's model, selected first.
  - The re-seed of the system prompt rides on the next turn, as above.
  - opencode also compacts a session by itself once a turn's context crosses `limit.context - maxOutput`, and that summarizes the system prompt away too. A turn that saw it (2.x: `session.compaction.ended`) notes the re-seed on the session when it ends, and the next prompt carries it, once.
- **Recovery.** A turn whose stream did not say how it ended reads its replies from `GET …/message`: the assistant items after its prompt, up to the next input.

## Interrupting a busy session from another session

`send_to_session` to a session that is mid-turn queues the message: the target reads it when its turn ends, which can be many minutes later, and acts on stale information in the meantime. A sender that has a correction ("the input you need is now in place", "the approach changed, do X instead") can send it with `interrupt: true`, and the target reads it between two tool calls of the turn it is on.

There are two ways in, and who is asking decides which:

- **The session the turn reports to cuts it short.** That is the target's parent or delegator, or the session whose message the turn is answering. The turn ends at a tool boundary and the message runs as the next one.
- **Anyone else's message joins the running turn.** The turn takes the message in at its next tool boundary and carries on. It is not ended, so its answer and its end-of-turn notice still go to whoever was waiting for them. The sender gets neither, and asks for a reply if it needs one. The session the turn reports to joins it as well where the engine cannot cut that turn.

- **The default is queueing.** An ordinary `send_to_session`, every child callback and every notice keep waiting for the end of the turn, exactly as before. Interrupting is opt-in per message, because a reply or a progress note sent up to a busy session should not cost it its turn. It is not a config key.
- **Joining a turn.** An OpenCode 2.x server turn takes the message as a steered input (`delivery: "steer"`), a Claude Code turn as a message typed in between two tool calls, on this host or another one. Neither stops a tool call or moves it to the background. The sender's earlier parked messages go in with it, in send order. A turn that ends before it took the message in gives it back, and it runs as a turn of its own. Once a message is being handed over it can no longer be replaced: `supersedes` answers `too-late`. An OpenCode 1.x server and `run` mode have no way in, so there the message waits for the turn to end.
- **Where it cuts.** Between two tool calls, not inside one that is already running. The engine knows what the server is executing from its event stream (a tool part is `running`, on 1.x; `session.tool.called` until its success or failure, on 2.x), and aborts the turn the moment no call is, through the same server abort an operator's interrupt uses (`POST …/abort` on 1.x, `POST …/interrupt` on 2.x, repeated until the session is quiet). A turn that is only generating text has no call in flight, so it is cut at once. The abort reaches the server a few milliseconds after the boundary is seen, so a call the model starts in that gap is aborted too; a model takes far longer than that between steps.
- **What is kept.** The session is not restarted. Its transcript, tool results and file edits so far stay, and the turn that was cut is recorded as interrupted, as it is when an operator's message cuts a turn.
- **What the target reads.** When the turn is cut, the messages this sender had parked behind it (in send order) and the new one are folded into one turn, and the target resumes with it as soon as the abort has settled: about 2 s after the boundary on a local server (the abort is confirmed by 1.5 s of quiet). Another session's parked message, a callback, an operator message and a `/compact` keep their own turns and their place in the line: the folded turn takes the place of this sender's earliest parked send, so another session's message parked before that is read first, and one parked after it is read after the folded turn. Nothing is folded when the turn is not cut (`waiting` until the abort fires, `held`, `unsupported`): those queue one turn per message, as before.
- **What the sender sees.** `status: "delivered (interrupted turn)"` when the turn was cut, and `status: "read (running turn)"` when the running turn took the message in. Otherwise `status: "queued"` with `interrupt` saying why: `joining` (the running turn reads it when the call it is on ends), `next-turn` (that turn ended first, and the engine runs the message by itself), `waiting` (a call has outlasted the sender's 4 s wait; the abort stays armed and fires at the call's end, and the message waits as a plain one meanwhile, so a long `sleep` delays the interrupt instead of losing what a call was writing), `held` (the target is compacting, its queue is paused, or its turn had just ended), `refused` (the operator started the turn, or it cannot take a message now and the sender may not cut it; see Guards), or `unsupported` (see below). A send identical to one already queued is reported `duplicate`; asking to interrupt then acts on the queued message (the reply carries `interrupt` as above), or says `reading` when the identical message is the one the running turn is already reading, and `already-read` when the target has read it. Once the cut has folded the sender's earlier sends into the interrupting one, that send can no longer be replaced: `supersedes` answers `too-late` and the target reads everything that was folded.
- **Guards.** The same as for an operator's message: a compaction under way or queued, and a paused queue, leave the turn alone, and the message queues. Only the session the running turn reports to may cut it: the target's parent or delegator, or the session whose message the turn is answering. A cut turn settles without its end-of-turn notice (its own answer is discarded) and the turn that replaces it reports to the interrupting sender, so a sibling, a child or any other session cutting it would take the notice from whoever is waiting on it. Their messages join the turn instead. A turn that reports to nobody cannot be cut by a session, only joined. A turn the operator started can be neither: its answer is the operator's, and the sender is told `refused`. It is for corrections, not for conversation.

This is the boundary cut of a session's `send_to_session`. The operator's own message API also takes `interrupt`, where it keeps its older meaning, the same as `delivery: "now"`.

Of OpenCode, only a server-mode turn can be cut this way. `run` mode has no events that say what the process is executing, so it is `unsupported`.

**Claude sessions** can be cut this way too, by their own mechanism (the section above describes OpenCode's):

- **Where it cuts.** Between two tool calls, never inside one. The engine follows the turn's hook stream: a call is running from its `PreToolUse` to its `PostToolUse` (or `PostToolUseFailure`), and the turn is ended with Esc, in the same tick as the last check that none is, so the process, and with it everything the turn started, stays. A turn that is only generating has no call running and is cut at once, once it has written something (streamed text, a tool call or a tool result). Before that Esc would take the turn's own prompt out of the conversation (on 2.1.331, cut in its first seconds, the resumed session no longer knew the task), so the cut waits for the first output: `waiting`, and armed. A cold-started turn counts the same way, so a cut cannot hit a CLI that is still booting.
- **Calls in flight are waited for, not moved.** A running Bash, an MCP call and a sub-agent the turn waits on all count as a call in flight: the interrupt waits for them to end (`waiting` past the sender's 4 s wait, and the cut stays armed). It does not do what voice barge-in does and move a running Bash to the background: the sender asked for a boundary, not for the command to change how it reports back. Work the turn left in the background (a `run_in_background` Bash or sub-agent, a Monitor) is not a call in flight: it keeps running through the cut, and its task notification wakes the session as usual.
- **What the target reads.** The cut turn settles as interrupted, the composer is emptied, and the folded message runs as the session's next turn on the same process: about 0.5 s after the boundary when the TUI stops at once, at most about 3 s when it is slow to say so.
- **Same limit as OpenCode.** A call the model starts in the few milliseconds the hook takes to reach the TUI can still be hit by the Esc; a model takes far longer than that between steps.
- **Joining waits for the call to end, and holds its hook.** Claude Code (2.1.353) moves a running Bash to the background about 7 s after a message is typed in, and the model may then end its turn with an interim answer. So the gateway keeps the message until no call of the turn is running or about to start, types it in while it holds its answer to the last call's `PostToolUse` hook, and lets the hook go once the terminal shows `Queued` under that message: Claude Code takes in what is queued as it goes on. The hold lasts at most 10 s. An operator's message to a running turn (a Todo mention, voice) is still typed in at once.
- **A session on another host is joined, not cut**, whoever asks.
- **`unsupported`** for a Claude-native command (`/usage`, `/compact`) and a turn behind the Rewind menu. A turn waiting on a permission dialog is not at a boundary: the cut waits until it is answered.

## Model discovery

`opencode models` prints one `provider/model` per line — every model the installed CLI can actually reach. 1.x is asked `opencode models --verbose`, whose records carry each model's context window and variants. OpenCode 2 has no `--verbose`, so the same records are read from `opencode api model.list --standalone` (the CLI's private server answering `GET /api/model`). OpenCode 2.6 answers that before its catalogue has loaded, with no model, so a private `opencode serve` is then read until it lists every configured provider and has stopped changing. Only if both fail is the plain `opencode models --standalone` used, without windows or variants. Every 2.x command here takes `--standalone`; without it the v2 CLI starts its background service and leaves it running. Hundredfold refreshes this on the background timer and on `POST /api/engines/refresh`.

**A slow first `--verbose` is waited for, not given up on.** The first run on a fresh opencode home bootstraps the instance before it lists anything, which can take about a minute. Discovery waits 14 s for it, then serves the plain list (no windows, no effort levels) and lets the run go on for up to 2 minutes. When it finishes, its catalogue replaces the plain list and the gateway sends `engines:updated`. Until then the effort levels are unknown rather than empty: an effort chosen for an opencode session, or set on an agent, is accepted and kept, and a turn that has one waits for the levels before it resolves the effort. A refresh over a catalogue that already has its details never falls back to the plain list this way.

**The first detailed answer gets a second look.** On a fresh home, opencode 1.x's first run lists the catalogue bundled in its binary while it fetches the current one (on 1.19.0 the first `models --verbose` listed 11 models, the very next run the 10 current ones), so a model newer than the binary would have no window or effort levels until the next refresh. The gateway serves that first answer at once, runs discovery once more, and takes the second answer. Until then only a model the first answer does not list counts as pending, so a turn on a listed model does not wait. This costs one extra `opencode models --verbose` per gateway start, warm or cold (a warm home answers the same twice); later refreshes run discovery once, and CLI commands such as `hundredfold limits` never take the second look.

**With no model pinned, the default is opencode's own.** The list is sorted by name, so its first entry says nothing about which model to use, and on a fresh home it can be one that has been retired. When `engines.opencode.model` is not set, discovery therefore also starts a private `opencode serve` (loopback, random password), reads which model opencode uses when none is named, and stops it. On 1.x that is the configured `model`; else the newest recent model still served; else the first provider's own default. On OpenCode 2 it is `/api/model/default`, once that names the configured `model` or has stood unchanged for 2 seconds (a configured model that is no longer served is passed over, as opencode itself does): a server that has just started (seen on 2.6.7) names no model, then a built-in one, before the real one. The first list waits for the answer, for at most 20 seconds, so nothing reads the list without it. Later refreshes check it behind the list. When OpenCode 2 names none within the 20 seconds, a configured `model` is used as it stands. When opencode cannot say, the last answer stands while it is still listed, else the first model listed is used. The server runs in a process group of its own and is ended with the gateway. Only a gateway killed outright (`kill -9`) in those few seconds can leave one running, to be ended by hand.

The catalog exists **only** once discovery has run: opencode ships no offline list, and what it reports depends entirely on which providers the operator configured on that machine. So an unrecognised model id is allowed through with a warning rather than refused — the same treatment Pi gets — because refusing it would reject an agent's own configured model for reasons that have nothing to do with the model.

---

## Known limits

- The terminal view exists only in server mode. In the default `run` mode there is no `/ws/pty` terminal for an opencode session.
- **Prompts that bypass Hundredfold are not copied into the Hundredfold chat.** Since the desktop terminal is interactive, so a prompt typed into opencode's own input box in the CLI view is one of these, alongside a programmatic `/ws/pty` `stdin` client and direct calls to the password-protected server API. It runs in the opencode session and shows in opencode's history and in the TUI, and the next Hundredfold turn's context includes it (it is the same opencode session), but the Hundredfold chat does not show it. Anything sent through the composer is in the transcript. Accepted as D5 and again.
- If a turn has to replace the server (see above) while an operator's own prompt is running in the terminal, that prompt is cut off.
- Provider-reported usage exists only for OpenCode Go (see Provider-reported usage above), and only with a key the gateway itself can find (a declared account's `keyEnv` variable, or opencode's own credential store on the gateway's machine): a remote host's own credential is never read. Any other provider is metered, when `usageLimits` is configured, from hundredfold's own turn ledger, which is an estimate and not the provider's account.
- **Run mode on OpenCode 2 cannot tell a lost conversation.** 2.x's `run -s <id>` creates a session under an id it does not know, rather than failing, so a `run` turn that resumes such an id starts with no history. Server mode is not affected (the session is looked up first, and an unknown one starts afresh with the transcript). It matters after an OpenCode 2 rollback and re-upgrade (see [opencode-2-upgrade.md](opencode-2-upgrade.md)).
- Attachments are named in the prompt text, on a remote turn by their path in the session's staged home. opencode's own `-f` flag is not wired up yet — Pi behaves the same way.
