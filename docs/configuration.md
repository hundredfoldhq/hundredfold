# Configuration

Almost every setting lives in one file, `config.yaml`, in your home folder. This page lists every key, what it does, and where to read
more. You rarely need to start here: most settings are in the app under **Settings**, and an agent can change the others if you
ask.

`~/.hundredfold` is the home of the default instance. [Another instance](instances.md) has its own, such as `~/.hundredfold-work`.

## Change a setting

- **In the app:** open **Settings**. Each change saves itself.
- **In the file:** edit `~/.hundredfold/config.yaml` and save.
- **By asking:** tell an agent what you want changed.

You only need to write the keys you want to change. Leave the rest out, and the defaults below apply. One part must always be
there, `engines.claude`, and `hundredfold setup` writes it.

Saving in Settings edits only what changed, so your comments and layout stay. A few rare layouts can't be edited this way: the
save is refused with a message, and the file is left as it was. Every save leaves `config.yaml` readable by your account alone.

If the file changed after you opened **Settings**, the app refuses to save over it. Press **Reload** and make the change again.

### When a change applies

The gateway reads the file again when you save it, and most changes apply at once. A chat that is working picks them up on its next
message.

These need `hundredfold restart`:

| Setting | |
|---|---|
| `gateway.host`, `gateway.port` | The address the gateway listens on |
| `logging` | All of it |
| `voice.enabled` | Turning voice mode on |
| `engines.claude.maxLivePtys`, `maxLivePtysByHost`, `autoApproveSafetyPrompts` | |
| `connectors` | Or press **Reload** beside the connector instances in **Settings > Connectors** |

If the file has a mistake, a running gateway keeps its last good settings and writes `Failed to reload config` to the
[log](logs.md). **Settings** refuses to save until you fix it, and a stopped gateway won't start.

### Keep secrets out of the file

These keys accept the name of an environment variable, written `"${NAME}"`, instead of the secret itself:

- `mcp.search.apiKey`, and the `env` values of your own MCP servers
- `voice.stt.apiKey`, `voice.tts.apiKey` and `sessions.titles.apiKey`, which accept nothing else
- `calendar.google.clientSecret` and `memory.backend.apiKey`
- values under `apps.settings`

Connector tokens have to be written in the file. Only your account can read the home folder, so keep it that way.

## Gateway

**Settings > Gateway** has the port and the host. The rest is in the file only.

| Key | Type | Default | What it does |
|---|---|---|---|
| `gateway.port` | number | `7777` | The port of the app |
| `gateway.host` | text | `127.0.0.1` | The address to listen on. `0.0.0.0` opens it to your network. See [Security](security.md) |
| `gateway.authRequired` | true/false | `true` | Ask for sign-in. Only `false` turns it off, and only on `127.0.0.1`: an address open to the network always asks. See [Sign-in](sign-in.md) |
| `gateway.authDisabled` | true/false | `false` | Turn sign-in off. Refused on an address open to the network |
| `gateway.insecureAllowUnauthenticatedNetwork` | true/false | `false` | Allow that anyway. Anybody on your network can then run agents |
| `gateway.trustedProxies` | list | none | Addresses of your own proxies. See [Behind a proxy or tunnel](behind-a-proxy.md) |
| `gateway.clientIpHeader` | text | not set | The header your proxy puts the visitor's address in |
| `gateway.userHeader` | text or list | not set | The header a single sign-on proxy puts the person's name in, to record who started a chat |
| `gateway.appLinks.ios` | list | none | iPhone apps that open this gateway's links, as `<team id>.<bundle id>`. See [Open links in the app](desktop-and-mobile.md#open-links-in-the-app) |
| `gateway.appLinks.android` | list | none | Android apps that do, each with a `package` and its `sha256` certificate fingerprints |
| `gateway.remoteMcp` | section | off | The connector for Claude apps. See [Remote MCP](remote-mcp.md) |
| `gateway.notesEnabled` | true/false | `true` | [Notes](notes.md). `false` turns them off |
| `gateway.resumeInterruptedSessions` | true/false | `true` | Carry on with chats that a restart interrupted |
| `gateway.todoDefaultSprint` | true/false | `true` | Put new top-level [Todos](todos.md) in the active sprint |
| `gateway.todoDepartments.allowed` | list | not set | The only departments a Todo may have. See [Departments](departments.md) |
| `gateway.todoDepartments.default` | text | not set | The one a new Todo gets when it names none |
| `gateway.todoQuietWatch.enabled` | true/false | `true` | Nudge the agent on a Todo that has gone quiet. See [Stalled work](stalled-work.md) |
| `gateway.todoQuietWatch.afterMinutes` | number | `15` | How long quiet lasts before the nudge |
| `gateway.todoQuietWatch.backgroundTaskMinutes` | number | `60` | The same, while the agent has a background command running |
| `gateway.todoRecovery.mode` | `off`, `classify-only`, `auto` | `classify-only` | What to do about stalled Todos: nothing, label them, or restart them |
| `gateway.allowFileCustomPaths` | true/false | `false` | Let a file be uploaded to a path you choose |
| `gateway.allowFileOpen` | true/false | `false` | Let an upload be opened on the gateway's machine |

The keys under `gateway.remoteMcp`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `enabled` | true/false | `false` | Turn the connector on. It refuses everybody until the next three are set |
| `access.teamDomain`, `access.aud` | text | none | Your Cloudflare Access team and application |
| `allowedEmails` | list | none | Who may connect |
| `resourceUrl` | address | none | The public address of the connector |
| `deniedEmails` | list | none | People to shut out at once, even if they are allowed above |
| `allowedOrigins` | list | none | Web pages that may call it. Claude's apps don't need this |

## Engines

**Settings > Engines** has the program, model and effort of Claude, Codex and Grok, and the fallback chains of every engine.
**Settings > Gateway** has the default engine. More: [Engines](engines.md).

`engines.default` is the engine your main assistant and the built-in agents use: `claude`, `codex`, `grok`, `antigravity`, `pi`, `opencode`,
`musecode` or `hermes`. The default is `claude`. An [agent](agents.md) whose file names no engine always runs on Claude.

### Every engine

Write these under the engine's name, such as `engines.codex.model`.

| Key | Type | Default | What it does |
|---|---|---|---|
| `bin` | text | found on your `PATH` | The program to run, as a name or a full path |
| `model` | text | the engine's own | The model for your main assistant, and for agents on this engine that name none. A Claude agent that names none gets `sonnet` |
| `effortLevel` | text | `high`, or the nearest level the model has | How hard to think, for agents that don't say. Not for opencode or Hermes |
| `childEffortOverride` | text | not set | Force one effort level on every chat an agent starts, whatever it asks for. Not for opencode or Hermes |
| `fallback` | list | none | What to use when this engine can't answer. See [Fallback chains](fallback-chains.md) |
| `fallbackModelMap` | mapping | none | Which model of the fallback engine stands in for which of this engine's, for chats that started on this engine |

### Claude

| Key | Type | Default | What it does |
|---|---|---|---|
| `engines.claude.accounts` | mapping | none | Named [accounts](accounts.md), each with a `configDir`, and optionally `remoteHost`, `remoteUser`, `fallback` and `fallbackModelMap` |
| `engines.claude.disableSubagents` | true/false | `true` | Keep Claude Code's own [subagents](native-subagents.md) off |
| `engines.claude.thinkingSummaries` | true/false | `true` | Show Claude's thinking in chats |
| `engines.claude.featuredModels` | list | the latest Opus, Sonnet and Fable | The models shown first in the picker |
| `engines.claude.autoApproveSafetyPrompts` | true/false | `true` | Answer Claude Code's built-in safety questions. With `false`, a person has to answer them in the [CLI view](cli-terminal.md) |
| `engines.claude.maxLivePtys` | number | `8` | How many idle engine processes stay ready on this machine |
| `engines.claude.maxLivePtysByHost` | mapping | the number above | The same for each remote host |
| `engines.claude.autoCompact` | section | on | Shorten long chats. See [below](#auto-compaction) |

### opencode

More: [opencode](engines-opencode.md).

| Key | Type | Default | What it does |
|---|---|---|---|
| `engines.opencode.mode` | `run`, `server` | `run` | Start opencode for each message, or keep it running. The CLI view needs `server` |
| `engines.opencode.server.maxIdle` | number | `2` | Idle servers kept on each host |
| `engines.opencode.server.maxIdleByHost` | mapping | the number above | The same for one host. `local` is the gateway's machine |
| `engines.opencode.server.idleTtlMs` | milliseconds | `900000` | Stop an idle server after this long |
| `engines.opencode.server.startTimeoutMs` | milliseconds | `30000` | How long a server may take to start |
| `engines.opencode.server.bootstrapTimeoutMs` | milliseconds | `120000` | How long it may then take to load its plugins |
| `engines.opencode.commandTimeoutMs` | milliseconds | `1800000` | The longest one command may run; at most 10 minutes on OpenCode 2.6. `0` turns Hundredfold's limit off |
| `engines.opencode.disableSubagents` | true/false | `true` | Keep opencode's own subagents off |
| `engines.opencode.disableFff` | true/false | `true` | Keep opencode's file indexer off, which can use a lot of CPU in large folders |
| `engines.opencode.accounts` | mapping | none | Named [accounts](accounts.md) |
| `engines.opencode.usageLimits.monthlyUsd` | mapping | none | Your monthly allowance for each model, to track what is left |
| `engines.opencode.subscriptionProviders` | list | `["opencode-go"]` | Providers with an allowance that refills |
| `engines.opencode.reprobeMinutes` | number | `60` | How long to wait before trying a used-up provider again |
| `engines.opencode.autoCompact` | section | off | Shorten long chats. Server mode only. See [below](#auto-compaction) |

An entry in `engines.opencode.accounts` has `provider` (a name you choose), `base` (the opencode provider to copy), `keyEnv` (the
variable that holds the key), and optionally `label`, `models` and `usageLimits`.

### Auto-compaction

The keys under `autoCompact`, for Claude and opencode. More: [Auto-compaction](auto-compaction.md).

| Key | Claude | opencode | What it does |
|---|---|---|---|
| `enabled` | `true` | `false` | `false` turns off everything below |
| `maxContextTokens` | `400000` | not set | Compact a chat when it reaches this size |
| `minContextTokens` | `100000` | `100000` | Compact an idle chat only if it is at least this size |
| `cacheWindowSeconds` | `3600` | `300` | How long a chat must be idle for that |

### Models

`models` sets what the model picker offers, by engine. **Settings > Engines** edits the list for Claude. Most engines report their
models themselves, so you need this only to add, rename or hide one.

```yaml
models:
  codex:
    default: gpt-5.5
    hidden: [an-older-model]
    models:
      - { id: gpt-5.5, label: "GPT-5.5", supportsEffort: true, effortLevels: [low, medium, high], contextWindow: 258400 }
```

## Chats

**Settings > Sessions** has the first two. A chat is called a session in the config.

| Key | Type | Default | What it does |
|---|---|---|---|
| `sessions.interruptOnNewMessage` | true/false | `true` | A new message stops the agent and starts at once. `false` queues it. The choice in the chat box wins over this |
| `sessions.archiveOnDone` | true/false | `true` | Archive a Todo's chats when it is done |
| `sessions.fallbackMode` | `fallback`, `fallback-children`, `auto-resume` | `fallback` | What a chat does at a usage limit. See [Fallback mode](session-fallback-mode.md) |
| `sessions.titles.provider` | `claude`, `openrouter`, `off` | `claude` | Who writes [titles for new chats](chats.md#give-chats-better-names) |
| `sessions.titles.apiKey` | `${NAME}` | not set | The variable that holds the key for it. A key written here is ignored |
| `sessions.titles.model` | text | `claude-haiku-5-5`, or `anthropic/claude-haiku-5.5` on OpenRouter | The model that writes them. With `claude`, use a Haiku model: Opus, Sonnet and Fable refuse, and the chat keeps its first name |
| `sessions.titles.timeoutMs` | 1000 to 30000 | `8000` | How long to wait for a title |
| `sessions.lateralMaxHops` | 1 to 64 | `12` | How many times agents may pass a message on before they must ask someone above them |

## What agents are told

In the file only.

| Key | Type | Default | What it does |
|---|---|---|---|
| `context.alwaysInclude` | list | none | Files in your home to add to every chat's instructions, such as `knowledge/now.md`. Keep them short |
| `context.maxChars` | number | `100000` | The longest those instructions may be |
| `context.boardReminder` | text or `false` | built in | The reminder about Todos added to each message. `{{default}}` in your text stands for the built-in one |
| `knowledge.guidance` | text | none | Extra advice on when and how to search your notes |
| `knowledge.missHint` | text | built in | What a search that finds nothing answers |

## Tools

In the file only. More: [Extra tools for agents](mcp-servers.md) and [Company tools](mcp.md).

| Key | Type | Default | What it does |
|---|---|---|---|
| `mcp.gateway.enabled` | true/false | `true` | Give agents the built-in tools for Todos, delegation and the rest |
| `mcp.gateway.engines` | mapping | all on | Turn those off for one engine: `{ grok: false }` |
| `mcp.browser.enabled` | true/false | off, unless `mcp.browser` is written | A browser that agents can drive |
| `mcp.browser.provider` | `playwright`, `puppeteer` | `playwright` | Which browser tool |
| `mcp.search.enabled` | true/false | `false` | Web search with Brave |
| `mcp.search.apiKey` | text | none | Your Brave key, as `"${BRAVE_API_KEY}"` |
| `mcp.fetch.enabled` | true/false | `false` | Read web pages. Needs `uvx` |
| `mcp.custom` | mapping | none | Your own MCP servers |

## Connectors and alerts

**Settings > Connectors** has the connectors, and **Settings > Cron** has the default delivery. More: [Connectors](connectors.md)
and [Alerts](alerts.md).

| Key | What it does |
|---|---|
| `connectors.slack` | `appToken`, `botToken`, `allowFrom`, `ignoreOldMessagesOnBoot`. See [Slack](connector-slack.md) |
| `connectors.discord` | `botToken`, `allowFrom`, `guildId`, `channelId`, `ignoreOldMessagesOnBoot`. See [Discord](connector-discord.md) |
| `connectors.telegram` | `botToken`, `allowFrom`, `ignoreOldMessagesOnBoot`, `telegramAuth`, `addressEmployees` (off by default: a message may [name the agent it is for](connectors.md#write-to-one-agent)). See [Telegram](connector-telegram.md) |
| `connectors.whatsapp` | `authDir`, `allowFrom`, `ignoreOldMessagesOnBoot`. See [WhatsApp](connector-whatsapp.md) |
| `connectors.<type>.employee` | The agent that answers there. Without one, your main assistant does |
| `connectors.instances` | A list, for several connectors of one type. Each has an `id`, a `type` and the keys above |

| Key | Type | Default | What it does |
|---|---|---|---|
| `notifications.connector`, `notifications.channel` | text | the cron alert channel | Where alerts for the operator go |
| `notifications.events` | mapping | all on | Turn one kind off: `fallback`, `paused`, `stopped`, `resumed`, `claudeAuth`, `remoteHost`, `mcpAttach`, `registryFault`, `calendar` |
| `cron.defaultDelivery` | `connector` and `channel` | none | Where [cron jobs](cron.md) post when they don't say |
| `cron.alertConnector`, `cron.alertChannel` | text | none | Where failed jobs are reported |
| `cron.alertThresholdMs` | milliseconds | not set | Also warn when a run takes longer than this |

## Calendar

**Settings > Calendar** has most of these. More: [Calendar settings](calendar-settings.md).

| Key | Type | Default | What it does |
|---|---|---|---|
| `calendar.enabled` | true/false | `true` | `false` removes the calendar for everybody. When it is on, each person still turns on their own |
| `calendar.timeZone` | zone name | the machine's | For people who have not chosen one |
| `calendar.google.clientId`, `clientSecret` | text | none | Your Google sign-in client. See [Google Calendar](calendar-google.md) |
| `calendar.maxRunsPerUserPerDay` | number | `30` | Scheduler runs one person may have in a day |
| `calendar.runs.monthlyUsdPerUser` | number | no limit | What one person's runs may cost in a month, in US dollars. `0` stops them |
| `calendar.runs.allowUnpricedModels` | true/false | `true` without a monthly limit, `false` with one | Allow models whose cost can't be counted |
| `calendar.runs.concurrency` | number | `2` | Runs at the same time |
| `calendar.runs.deadlineMin` | minutes | `15` | Stop a run after this long |
| `calendar.runs.allowed` | `engines`, `models`, `employees` | the instance's defaults | What people may choose for their own runs |

## Memory

In the file only. See [Memory](memory.md), which says what to check first.

| Key | Type | Default | What it does |
|---|---|---|---|
| `memory.enabled` | true/false | `false` | Keep long-term memory for agents. Needs sign-in |
| `memory.backend.type` | `mem0` | `mem0` | The kind of memory server |
| `memory.backend.url` | text | none | Its `http` or `https` address |
| `memory.backend.apiKey` | text | none | Its key, or `"${NAME}"` |

## Voice

**Settings > Voice** has what speaks, the speed, the speaking style and the sound cues. More: [Voice mode](voice.md) and
[Set up voice](voice-setup.md).

| Key | Type | Default | What it does |
|---|---|---|---|
| `voice.enabled` | true/false | `false` | Turn voice mode on |
| `voice.mode` | `hands-free`, `push-to-talk` | `hands-free` | How you take your turn |
| `voice.language` | code | `en` | The language you speak. Local speech is English only |
| `voice.stt.provider` | `local`, `openai`, `openai-compatible` | `local` | What hears you |
| `voice.tts.provider` | `local`, `openai-compatible`, `ming` | `local` | What speaks |
| `voice.stt.model`, `voice.tts.model` | text | the provider's own | Which model |
| `voice.stt.apiKey`, `voice.tts.apiKey` | `"${NAME}"` | none | The variable that holds the key |
| `voice.stt.baseUrl`, `voice.tts.baseUrl` | address | none | For `openai-compatible`, without `/v1` |
| `voice.tts.voice` | text | the provider's own | Which voice |
| `voice.tts.speed` | 0.5 to 2 | `1` | How fast it speaks. Not for `ming` |
| `voice.ming.baseUrl` | address | `http://127.0.0.1:8791` | The [Ming server](voice-setup.md#speak-with-ming), without `/v1` |
| `voice.ming.voice` | `US_Emma`, `UK_George`, `UK_Charlotte` | `US_Emma` | Ming's voice |
| `voice.stylePrompt` | text | none | How replies should sound |
| `voice.prompt`, `voice.promptFile` | text | built in | Replace the voice instructions, inline or from a file in your home |
| `voice.holdingLine` | text | built in | What it says when you speak while it is busy |
| `voice.vad.silenceMs` | milliseconds | `1000` | The pause that ends your turn |
| `voice.vad.unfinishedHoldMs` | milliseconds | `800` | Extra wait when you sound unfinished |
| `voice.vad.afterInterruptSilenceMs` | milliseconds | `silenceMs` plus 1000 | The pause that ends your turn after you interrupt |
| `voice.vad.threshold`, `minSpeechMs`, `prerollMs` | number | `0.5`, `250`, `300` | How readily sound counts as speech |
| `voice.filter.minConfidence`, `noSpeechThreshold`, `phantomMaxMs`, `phantomPhrases` | mixed | `0.3`, `0.8`, `500`, built in | What is dropped as noise |
| `voice.bargeIn.enabled`, `minSpeechMs`, `onsetThreshold` | mixed | `true`, `250`, `0.02` | Interrupting it by speaking |
| `voice.autoBackground.enabled`, `afterSeconds` | mixed | `true`, `5` | Let long work carry on while you talk |
| `voice.cues.enabled`, `volume` | mixed | `true`, `0.3` | The soft sounds while it works |
| `voice.limits.maxUtteranceSeconds`, `maxConcurrentAttachments` | number | `60`, `4` | The longest turn, and how many voice connections at once |
| `voice.local.device` | `auto`, `gpu`, `cpu` | `auto` | Where local speech runs |
| `talk.kokoro.voice`, `modelDir`, `sidecarPort` | mixed | built in | The optional Kokoro voice for [Read aloud](read-aloud.md) |

## Remote hosts and terminals

In the file only. More: [Remote hosts](remote-execution.md) and [Terminals](terminals.md).

| Key | Type | Default | What it does |
|---|---|---|---|
| `remote.root` | path | required | The folder on the remote host that agents must work inside |
| `remote.mount` | path | required | Where your home is mounted on the remote host |
| `remote.claudeConfigDir` | path | the user's own | The Claude Code profile to use there |
| `remote.wakeCommand` | command | none | Wakes a sleeping host. Runs on the gateway |
| `remote.wakeMac` | MAC address | none | Wakes it over the network instead |
| `remote.remountCommand` | command | none | Mounts your home again after a wake. Runs on the remote host |
| `remote.wakeTimeoutMs` | milliseconds | `300000` | How long the wake command may run |
| `remote.waitMs` | milliseconds | `240000` | How long to wait for the host |
| `remote.probeIntervalMs` | milliseconds | `10000` | How often to check |
| `remote.mountWaitMs` | milliseconds | `120000` | How long to wait for the mount after that |
| `remote.notifyWake` | true/false | `false` | Send an alert each time a chat waits for a host |
| `terminal.enabled` | true/false | `true` | Terminals in the app |
| `terminal.hosts` | list | none | More machines, each with `id`, `host`, and optionally `label`, `user` and `cwd` |
| `terminal.employeeHosts` | true/false | `true` | Also offer the hosts your agents run on |
| `terminal.localLabel` | text | the machine's name | What to call this machine |
| `terminal.shell` | path | your shell | The shell to open |
| `terminal.maxLive` | number | `16` | Open terminals at once |

## Work grants

**Settings > Work**. Off by default. More: [Work grants](work-grants.md). Changes apply without a restart.

| Key | Type | Default | What it does |
|---|---|---|---|
| `workGrants.enabled` | true/false | `false` | Make heavy commands take turns |
| `workGrants.wrap` | true/false | `true` | Run recognised heavy commands under a grant, on Claude and OpenCode (not on Windows, nor where [your own permission rules](work-grants.md#before-you-turn-it-on) could apply) |
| `workGrants.heavy.add` | list | none | More heavy commands, each with `match`, and optionally `cpus` and `runMinutes` |
| `workGrants.heavy.remove` | list | none | Default heavy commands to leave alone, by their exact words |
| `workGrants.hosts.<name>` | mapping | none | One machine: `local`, or `host` or `user@host` for a remote one. A machine not listed is off |

Each machine takes:

| Key | Type | Default | What it does |
|---|---|---|---|
| `backend` | `off`, `enforced`, `command` | `off` | How heavy work runs there |
| `command` | list of words | none | Needed for `command`. The work is added after it |
| `atOnce` | number | no limit | `command` only: grants running at once |
| `grantCpus` | number | half the CPUs | CPUs all grants share |
| `grantSize` | number | an eighth, at least 2 | CPUs one grant gets |
| `sessionCpus` | number | a sixteenth, at least 1 | CPUs one session may use without a grant. `0` is no limit |
| `sessionsCpus` | number | 3/16, at least 1 | The same for all sessions together. `0` is no limit |
| `containerCpus` | number | 3/16, at least 1 | Used to work out what is kept free. `0` is no limit. It does not limit containers by itself |
| `waitMinutes` | number | `25` | How long a request waits |
| `runMinutes` | number | `60` | Time limit for a grant: when a running command is stopped, unless `--time` or its entry in the heavy list says otherwise |

## Apps, hooks and spending

| Key | Type | Default | What it does |
|---|---|---|---|
| `apps.enabled`, `apps.disabled` | lists | none | Which [custom apps](apps.md) are on. An app in neither list is off. Set in **Settings > Apps** |
| `apps.settings` | mapping | none | Settings for each app, by its id |
| `apps.sessions.quickModel` | text | `haiku` on Claude | The model for an app's quick questions |
| `hooks` | list | none | What to do when a Todo changes. See [Board hooks](board-hooks.md) |
| `budgets.employees` | mapping | none | A monthly cap in US dollars for each agent. See [Spending caps](spending-caps.md) |

## Names, appearance and logs

| Key | Type | Default | What it does |
|---|---|---|---|
| `portal.companyName` | text | `Hundredfold` | Your company's name. Set in **Settings > Branding** |
| `portal.companyPrefix` | text | from the name | The letters in front of Todo numbers |
| `portal.portalName` | text | `Hundredfold` | The name of your main assistant and of the app |
| `portal.operatorName`, `portal.operatorEmoji` | text | none | What agents call you, and your picture |
| `portal.language` | text | `English` | The language agents answer in |
| `navigation.sidebar`, `bottomBar`, `more` | lists | built in | The order of the menus. Set in **Settings > Navigation** |
| `logging.level` | `debug`, `info`, `warn`, `error` | `info` | How much to log. Set in **Settings > Logging**. See [Logs](logs.md) |
| `logging.stdout`, `logging.file` | true/false | `true` | Where to log: the terminal, and `logs/gateway.log` |

The gateway keeps `portal.onboarded`, `portal.setupComplete` and the `hundredfold` section for itself. Leave them alone.

## Old keys

These are still accepted, so an old file loads.

| Key | Now |
|---|---|
| `sessions.rateLimitStrategy`, `sessions.fallbackEngine` | Still work. Use `engines.claude.fallback` |
| `stt` | Ignored. Use `voice.stt` |
| `talk.enabled`, `talk.engine`, `talk.orchestratorModel` | Ignored |
| `workflows`, `realtime` | Ignored. The features were removed |
| `engines.freebuff` | Ignored. The engine was removed |
| `gateway.streaming` | Ignored |

## Files beside it

Everything in your home folder that you might edit:

| Path | What it is | Applies |
|---|---|---|
| `org/` | One YAML file for each [agent](agents.md) and [department](departments.md) | At once |
| `cron/jobs.json` | Your [cron jobs](cron.md) | At once |
| `skills/` | One folder for each [skill](skills.md) | At once |
| `apps/` | One folder for each [custom app](apps.md) | At once |
| `knowledge/` | [Notes](notes.md) and other files agents can search | At once |
| `CLAUDE.md` | The standing instructions your main assistant reads. `AGENTS.md` is a link to it | In new chats |
| `board-walk.md` | The rules for [Auto-Dispatch](auto-dispatch.md) | At its next run |

Leave these to the gateway: `sessions/` (the database), `secrets/`, `state/`, `tmp/`, `gateway.json` (which holds the access token)
and `gateway.pid`. Accounts for other people are in the database, not in a file.

## Environment variables

Set these for the gateway process, for example in the service that starts it.

| Variable | What it does |
|---|---|
| `HUNDREDFOLD_HOME` | The home folder to use, as a full path |
| `HUNDREDFOLD_INSTANCE` | The instance to use, by its full name, such as `hundredfold-work`. The same as `-i` |
| `HUNDREDFOLD_PORT`, `HUNDREDFOLD_HOST` | Win over `gateway.port` and `gateway.host`. **Settings** can't change the value while they are set |
| `HUNDREDFOLD_NO_OPEN` | Set to `1` to stop `hundredfold start` opening a browser |
| `HUNDREDFOLD_CLAUDE_USAGE_API` | Set to `off` to stop asking Anthropic how much of your allowance is used |
| `CLAUDE_CONFIG_DIR` | Where Claude Code keeps its sign-in and settings, if not `~/.claude` |

The gateway also passes engine keys such as `XAI_API_KEY` or `META_API_KEY` to the engines that use them. See
[Engines](engines.md).

## Related

- [Command line](cli.md)
- [Logs and troubleshooting](logs.md)
- [Backups](backups.md)
- [Several instances](instances.md)
