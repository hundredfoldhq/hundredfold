# Connectors

A connector lets you talk to your agents from Slack, Discord, Telegram or WhatsApp. You send a message there, an agent answers
there, and the whole conversation is also an ordinary chat in Hundredfold.

Each connector connects outwards from your machine, so you don't need a public address or an open port.

> **Decide who may talk to it before you turn it on.** Whoever can message a connector gives instructions to an agent that runs
> commands on your machine, and Hundredfold treats them as you. Except on WhatsApp, a connector with no list of allowed people
> answers everyone who can reach it. See [Choose who can use it](#choose-who-can-use-it).

## Set one up

Follow the page for your app:

- [Slack](connector-slack.md)
- [Discord](connector-discord.md)
- [Telegram](connector-telegram.md)
- [WhatsApp](connector-whatsapp.md)

You enter the tokens in **Settings > Connectors** or in `config.yaml`. Then press **Reload** beside **Connector Instances**. That
restarts every connector with the new settings. A connector does not pick up a change on its own.

## Choose who can use it

Set `allowFrom` on every connector. What happens without it depends on the app:

| App | With no `allowFrom` | What to list |
|---|---|---|
| Slack | Everyone in the workspace who can message the app or is in a channel with it | Member IDs, such as `"U0123ABCD"` |
| Discord | Everyone in a server the bot has joined, and anyone who can message it directly | User IDs, in quotes |
| Telegram | Anyone on Telegram who finds the bot | User IDs, as numbers |
| WhatsApp | Only you, in your own "Message yourself" chat | Phone numbers in the form `"447700900000@s.whatsapp.net"` |

A message from anyone else is ignored, with no reply.

These people are not the same as [people with accounts](people.md). A connector has no viewer or collaborator role: someone is
either allowed to talk to the agent or not.

## Say which account is yours

Set `operatorId` to your own account's ID on each connector you use yourself:

```yaml
connectors:
  telegram:
    botToken: "123456:ABC..."
    allowFrom: [123456789]
    operatorId: 123456789
```

You can fill in **Your account ID** in **Settings > Connectors** instead. It takes effect at once, with no reload.

| App | What to put | How to find it |
|---|---|---|
| Slack | Your member ID, `"U0123ABCD"` | Your profile, then **Copy member ID** |
| Discord | Your user ID, in quotes | Turn on **Developer Mode**, right-click your name, then **Copy User ID** |
| Telegram | Your numeric user ID, not your `@name` | The number you list in `allowFrom` for yourself |
| WhatsApp | Your number, `"447700900000@s.whatsapp.net"`, if you write from a second phone | Your "Message yourself" chat counts without it |

Only your **one-to-one chat** with the bot, from that account, can [use private memory](memory.md#private-memory-in-a-chat-app),
and on Telegram reach [your own agents](private-boards.md#make-agents-of-your-own). Groups and channels never do, whoever
writes (see [what this does not cover](memory.md#private-memory-in-a-chat-app)). Without `operatorId`, or with one that is not an ID, no chat of that connector does. `operatorId` lets nobody in:
`allowFrom` still decides that.

## Send an app to one agent

Messages go to your main assistant unless the connector names an agent. Set `employee` to the agent's name:

```yaml
connectors:
  slack:
    appToken: "xapp-..."
    botToken: "xoxb-..."
    allowFrom: ["U0123ABCD"]
    employee: support-lead
```

Two kinds of agent can't be named as a connector's `employee`: one in a [scoped department](departments.md), and one that
belongs to a [personal board](private-boards.md). The sender is told why.

## Write to one agent

A Telegram connector that doesn't name an agent can let each message say who it is for. It is off by default:

```yaml
connectors:
  telegram:
    botToken: "123456:ABC..."
    allowFrom: [123456789]
    addressEmployees: true
```

Press **Reload** beside **Connector Instances** after you change it. Then:

- **Start a message with `@name`**, the agent's name, to send it to that agent: `@support-lead did the refund go through?`
  Capitals don't matter. The name only counts at the very start of what you type.
- **Reply to a message an agent sent**, with Telegram's reply, to answer that agent. The agent is given the text of the message
  you replied to. This covers its answers, what it posted to the chat by itself and what its cron jobs delivered.
- If you do both, the `@name` you type wins.

**Everyone in the Telegram chat reads the answer.** An agent answers in the chat it was asked in, whatever the answer holds. If it
has read a [private board](private-boards.md) or a [private memory store](memory.md#private-and-personal-stores), that can include
private content, for whoever is in the Telegram chat, even somebody who can't open the agent's chat in Hundredfold. Nothing holds
such an answer back. The same is true of a connector that names one agent.

**A reply passes private content on as private.** If the message you reply to came from a chat that had read something private,
the agent's chat that is given its text becomes private too, as when one chat
[messages another](private-boards.md#what-happens-to-a-chat-that-reads-one). If Hundredfold can't tell whether it was private, the
agent gets your words without the text you replied to.

**The name above an answer.** An agent you addressed answers with its display name on a line of its own, above its first
message, so you can see who you would be replying to. What the agent posted to the chat by itself and what its cron jobs
delivered carry no name, because that text is the agent's own. A reply to one still goes to the agent that sent it. The main
assistant's answers carry no name either.

Each agent has its own chat for each Telegram chat, apart from your main assistant's. A message with neither goes to the main
assistant, as before. So does a reply to anything no agent sent, such as a message from the main assistant or a refusal.

Only the newest 1,000 messages that agents sent to a Telegram chat are remembered. A reply to an older one, or to one sent
before you turned this on, is routed as if the setting were off.

**Your own agents.** In your own one-to-one chat with the bot ([`operatorId`](#say-which-account-is-yours)), `@name` and a
reply reach [the agents on your personal board](private-boards.md#make-agents-of-your-own) too.

**Names that can't be reached.** If no agent has the name, or it belongs to an agent in a
[scoped department](departments.md), or on a [personal board](private-boards.md) outside your own chat, the bot says so in the
same words and no agent gets the message. It does the same, without repeating the name, when you reply to an agent that can't be reached, such as one
since renamed or removed.

If you give the connector another bot, replies to what the old one sent are no longer followed.

**The bot's own username is not an address.** A message that starts with `@your_bot` names nobody, even if an agent has that
name, so give the agent another one. It goes to the main assistant, or, if it is a reply to an agent's message, to that agent.
Every other `@name` at the start counts, a person's username included:
in a group where the bot sees every message, it answers those too.

What is addressed or sent as a reply:

| Message | What happens |
|---|---|
| `/new`, `/status`, `/model` | Acts on that agent's chat: `@support-lead /new`, or `/new` as a reply to the agent |
| `/doctor`, `/cron` | Does what it always does |
| Any other text starting with `/`, `/stop` included | Goes to the agent as typed |
| A photo or file | Put `@name` in the caption, or send it as a reply |
| An album | One caption with `@name` addresses the whole album, and an album sent as a reply goes whole to the agent it answers |
| A voice message | Reply to the agent, or write `@name` in the caption. A name you say aloud is not read |
| A forwarded message | Its words never address anyone |

[Sign-in commands](connector-telegram.md#sign-engines-in-from-telegram) are handled by the gateway as before. Addressed with
`@name`, they go to the agent as text.

Other apps don't have this yet. `addressEmployees` on a Slack, Discord or WhatsApp connector does nothing, and the gateway logs
it as a config problem.

## Run several of the same kind

To give two agents a bot each, list them under `connectors.instances`. Each entry needs its own bot on the app's side.

```yaml
connectors:
  instances:
    - id: telegram-research
      type: telegram
      employee: research-lead
      botToken: "123456:ABC..."
      allowFrom: [123456789]
    - id: telegram-writing
      type: telegram
      employee: writer
      botToken: "654321:DEF..."
      allowFrom: [123456789]
```

- `id` is the connector's name, in lowercase letters, numbers, hyphens and underscores. Use it wherever Hundredfold asks for a
  connector, such as a [cron job's](cron.md) `delivery`.
- `type` is `slack`, `discord`, `telegram` or `whatsapp`.
- The other keys are the same as for a single connector.

A connector written directly under `connectors`, such as `connectors.slack`, has its type as its name. You can use both forms
together.

**Settings > Connectors > Add Instance** does the same for all four apps.

## How a conversation maps to a chat

| App | One chat for each |
|---|---|
| Slack | direct message, or thread in a channel |
| Discord | direct message, channel, or thread |
| Telegram | private chat or group |
| WhatsApp | person who writes to you |

The chat keeps its history between messages. Everyone in a shared channel or group is in the same chat.

The agent's answer arrives when its turn is finished, not word by word. While it works, the app shows it typing. A long answer is
split into several messages.

If you send another message while the agent is working, it waits for the turn to finish.

## Commands

Send one of these as a message of its own:

| Command | What it does |
|---|---|
| `/new` | Starts afresh. The old chat is deleted, unless it is linked to a Todo |
| `/status` | Shows the engine, model, state and queue of this conversation |
| `/model <name>` | Changes the model for this conversation |
| `/doctor` | Lists the engines and whether each connector is running |
| `/cron list` | Lists cron jobs |
| `/cron run <name>` | Runs a job now |
| `/cron enable <name>`, `/cron disable <name>` | Turns a job on or off |

Anyone allowed to use the connector can use all of them. Slack handles messages that start with `/` itself, so see
[Slack](connector-slack.md#commands) before you try them there.

## Files

Send a file with your message and the agent can open it. The copy on your machine is deleted when the turn ends, so ask the agent
to save anything you want kept.

Agents send text back, not files. Open the chat in Hundredfold to see a file an agent made.

[Telegram](connector-telegram.md#voice-messages) also turns voice messages into text.

## Let agents post to a channel

An agent can send a message through any connector you have set up, without being asked from there. Tell it which connector and
which channel. A [cron job](cron.md) can post its result, and [alerts](alerts.md) go out the same way.

## Settings

These work for every connector:

| Key | What it does | Default |
|---|---|---|
| `allowFrom` | Who may talk to it | See [the table above](#choose-who-can-use-it) |
| `employee` | The agent that answers | The main assistant |
| `operatorId` | [Your own account](#say-which-account-is-yours), whose one-to-one chat may use private memory | None |
| `addressEmployees` | Telegram only: lets a message [name the agent it is for](#write-to-one-agent) | `false` |
| `ignoreOldMessagesOnBoot` | Skips messages sent while the gateway was stopped | `true` |

The connectors in `config.yaml` hold live tokens. Keep that file private. See [Security](security.md#where-secrets-live).

## When it doesn't answer

1. Open **Activity** and look for the connector's name. A wrong token is logged there when the connector starts.
2. Check that your own ID is in `allowFrom`, written the way the table above shows. An ignored message is not answered in the
   chat. Some are reported in **Activity**, such as a [WhatsApp](connector-whatsapp.md) sender whose number is unknown or a
   [Slack](connector-slack.md) thread that can't be read.
3. Press **Reload** in **Settings > Connectors** after any change.
4. From another connected app, send `/doctor` to see the state of each connector.

## Limits

- There are no connectors for email or iMessage.
- A message sent while the gateway was stopped is skipped by default.

## Related

- [Alerts](alerts.md)
- [Cron jobs](cron.md)
- [Security](security.md)
