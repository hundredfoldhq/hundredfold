# Engines

An engine is the coding agent that does the work: a command-line program such as Claude Code or Codex. You install it and sign
in to it yourself. Hundredfold finds it and runs your agents on it.

One engine is enough to start. With more than one, you can give each agent the engine that suits it, and
[fall back](fallback-chains.md) to another when one reaches its limit.

## Compare the engines

| Engine | Made by | Type in its own terminal | Effort levels | On another machine | Usage shown |
|---|---|---|---|---|---|
| [Claude Code](#claude-code) | Anthropic | Yes | Yes | Yes | Yes |
| [Codex](#codex) | OpenAI | Yes | Yes | No | Yes |
| [Grok](#grok) | xAI | Yes | Yes | No | No |
| [Antigravity](#antigravity) | Google | Yes | No | No | No |
| [Pi](#pi) | Open source | No | On models that think | Yes | No |
| [opencode](engines-opencode.md) | Open source | In server mode | On models that offer them | Yes | For some providers |
| [Muse Code](engines-musecode.md) | Meta | Yes | On models that offer them | Yes | After the first turn |
| [Hermes](engines-hermes.md) | Nous Research | Yes | No | No | No |

- **Every engine** works in the normal chat view and gets the [company tools](mcp.md), so its agents can read Todos and
  delegate.
- **Its own terminal** is the [CLI view](cli-terminal.md) of a chat. You can type into it on a desktop. A phone or tablet
  shows it without taking typing.
- **On another machine** means an agent can work over SSH. See [Remote execution](remote-execution.md).
- **Several accounts** work for Claude Code and opencode only. See [Accounts](accounts.md).
- **Your own [MCP servers](mcp-servers.md)** reach Claude Code, Codex, opencode, Muse Code and Hermes. Grok, Antigravity and Pi
  get the company tools only.
- **Agents in a [scoped department](departments.md)** run on Claude Code or opencode only.

## Install an engine

Install and sign in as the user who runs the gateway, on the gateway's machine. For an agent that works on another machine, do
it there. opencode, Muse Code and Hermes have their own pages, linked in the table.

### Claude Code

```bash
curl -fsSL https://claude.ai/install.sh | bash    # or: npm install -g @anthropic-ai/claude-code
claude auth login
```

It needs a paid Claude plan or an Anthropic Console account. On a plan, chats use the plan's allowance. Hundredfold does not
pass `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` to Claude Code, so sign in with the command above.
See [Claude sign-in on a server](claude-auth.md).

### Codex

```bash
npm install -g @openai/codex
codex login                  # on a machine with no browser: codex login --device-auth
```

You can sign in with a ChatGPT plan or an OpenAI API key.

### Grok

```bash
npm install -g @xai-official/grok
grok login --device-auth     # or run grok once and sign in from the browser
```

The model of a Grok chat is fixed after its first turn. Start a new chat to use another one.

### Antigravity

Install the Antigravity CLI from [Google's install page](https://antigravity.google/docs/cli/install), then sign in:

```bash
agy login                    # on a machine with no browser: agy login --no-browser
```

The thinking level is part of the model's name, such as **Gemini 3.5 Flash High**, so there is no separate effort setting.

### Pi

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi                           # then type /login
```

Pi works with many model providers, and most of them charge by use. Its models appear in Hundredfold as `provider/model`. Set
one as the default, because Pi's own list depends on the providers you connected:

```yaml
engines:
  pi:
    model: openrouter/z-ai/glm-5
```

## Choose the default engine

Your main assistant and the built-in agents use the default engine. Set it in **Settings > Gateway > Default Engine**, or in
`~/.hundredfold/config.yaml`:

```yaml
engines:
  default: claude
```

It doesn't change your other agents. An [agent](agents.md) runs on the engine in its own file, or on Claude if the file names none.

The list offers the engines installed on the gateway's machine.

## Choose an engine for an agent

Open **Organization**, edit the agent, and set **Engine · Model · Effort**. The change applies to the agent's new chats. In the
agent's file the same settings are:

```yaml
engine: codex
model: gpt-5.5
effortLevel: high
```

## Choose an engine for a chat

Open the model picker: the model's name beside the message box, or under **Model** in the chat's **Context** panel. Pick a
model and an effort level there. **Switch engine…** lists the other engines you have installed.

You can change a chat that has already started, as long as no turn is running. After a change of engine, the new one can look
the earlier messages up, but it does not start with them in mind. Say what matters in your next message.

## Update the model list

Hundredfold asks each installed engine which models it offers: when the gateway starts, and every six hours after that. To ask
now, open the model picker, choose **Switch engine…**, then **Refresh models**.

Claude's list starts with the three latest model families. **More models** shows the rest.

- **Hide or add a Claude model** under **Claude Models** in **Settings > Engines**.
- **For Codex, Grok, Antigravity and Muse Code**, hide or rename a model in `config.yaml`:

```yaml
models:
  codex:
    hidden: [gpt-5.1-codex-mini]
    models:
      - { id: gpt-5.5, label: "GPT-5.5 (main)" }
```

## Settings

**Settings > Engines** has the program path and model for Claude, Codex and Grok, and the effort level for the first two. In
`config.yaml`, these keys go under `engines.<name>`. The names are `claude`, `codex`, `grok`, `antigravity`, `pi`, `opencode`, `musecode` and
`hermes`.

| Key | What it does | Default |
|---|---|---|
| `bin` | Path to the program, when Hundredfold can't find it | Found on your PATH and in the usual install folders |
| `model` | The model for your main assistant, and for agents on this engine that name none. A Claude agent that names none gets `sonnet` | The engine's own default |
| `effortLevel` | How hard the model thinks, for engines with effort levels | `high`, or the nearest level the model has |
| `childEffortOverride` | The effort level for chats that another agent started, to save cost. Not for opencode or Hermes | Not set |
| `fallback` | Where to go when this engine can't serve a turn. See [Fallback chains](fallback-chains.md) | None |

## If an engine is missing

- **It says "Not installed" in Settings > Engines.** Run the program by name in a terminal, as the user who runs the gateway. If
  that works, put its full path in `bin`.
- **It is installed but turns fail.** Check the sign-in on the **Engines** page. See [Engine sign-ins](engine-logins.md).

## Related

- [Accounts](accounts.md)
- [Engine sign-ins](engine-logins.md)
- [Usage limits](usage-limits.md)
- [Fallback chains](fallback-chains.md)
- [The CLI view](cli-terminal.md)
