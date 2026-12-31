# Connectors

Connectors are modular adapters that bridge external messaging platforms with {{portalName}}'s session manager.

## Connector Interface

```typescript
interface Connector {
  name: string;
  id: string;             // Connector instance id and registry key
  start(): Promise<void>;
  stop(): Promise<void>;
  getCapabilities(): ConnectorCapabilities;   // threading, message edits, reactions, attachments
  getHealth(): ConnectorHealth;
  reconstructTarget(replyContext: ReplyContext): Target;
  // A send resolves when delivered, with the platform's message id if it has one, and rejects if it did not land
  sendMessage(target: Target, text: string): Promise<string | undefined>;
  replyMessage(target: Target, text: string): Promise<string | undefined>;
  addReaction(target: Target, emoji: string): Promise<void>;
  removeReaction(target: Target, emoji: string): Promise<void>;
  editMessage(target: Target, text: string): Promise<void>;
  setTypingStatus?(channelId: string, threadTs: string | undefined, status: string): Promise<void>;
  onMessage(handler: (msg: IncomingMessage) => void): void;
  getEmployee?(): string | undefined;   // The agent this connector instance is bound to
}

interface IncomingMessage {
  connector: string;     // Connector instance id
  source: string;        // Platform, such as slack
  sessionKey: string;    // Which conversation, and so which session, it belongs to
  replyContext: ReplyContext;   // What a reply needs to find its way back
  messageId?: string;
  channel: string;
  thread?: string;
  user: string;          // Username where the platform sends one; on Slack the user ID, on WhatsApp the number
  userId: string;        // Platform user ID
  directSender?: string; // The sender's ID, only when the message is from a one-to-one chat with them
  text: string;
  typedText?: string;    // The part of `text` the sender wrote, without what the connector quotes or describes
  attachments: Attachment[];
  raw: unknown;          // The platform's own event
  transportMeta?: JsonObject;
}
```

## The operator's own account

`operatorId`, on any connector or instance, is the operator's own account ID there (a Telegram user ID, a Slack member ID,
a Discord user ID in quotes, or a WhatsApp JID). Only the operator's one-to-one chat from that account may use private
memory and, on Telegram, reach the operator's own agents. Groups, channels and everyone else in `allowFrom` get neither.
It does not let anyone in. WhatsApp's note-to-self chat counts without it. A change applies at once.

## Telegram Provider Authentication

Provider authentication from Telegram is opt-in. Add `telegramAuth` under the
Telegram connector to enable it:

```yaml
connectors:
  telegram:
    botToken: ...
    allowFrom:
      - 123456789
    telegramAuth:
      enabled: true
      ownerUserIds:
        - 123456789
      flowTtlSeconds: 600
```

Every `ownerUserIds` entry must also appear in `allowFrom`. Invalid or
non-allow-listed owner IDs are ignored. Authentication commands are accepted
only in private chats and only from configured owners. With `telegramAuth`
absent or disabled, Telegram messages follow the normal connector path.
If no configured owner remains after that filtering, authentication stays disabled.

The supported commands are:

- `/auth_claude` — start Claude authentication.
- `/auth_codex` — start Codex device authentication.
- `/auth_status` — show the current Claude and Codex authentication status.
- `/auth_cancel` — stop active authentication flows.
- `/auth_input <code>` — explicit input form retained for compatibility. Codes
  match `AAAA-BBBB` or `AAAA-BBBBB`; provider tokens are not accepted. While one
  flow is active, the code or Claude loopback
  `http://localhost:<port>/callback?...` URL may also be sent as a standalone
  message. Hundredfold extracts Claude's one-time `code#state` value when both fields
  are present.

The space forms (`/auth claude`, `/auth codex`, `/auth status`,
`/auth cancel`, and `/auth input <code>`) are also supported. Secret-bearing
auth input is deleted best-effort after receipt. The CLI uses the gateway's
normal working directory and environment, so native npm/Homebrew installs use
their normal provider credential locations and Docker uses the paths configured
by the image.

## Slack Connector

Uses `@slack/bolt` with Socket Mode (no public URL required).

### Configuration

```yaml
connectors:
  slack:
    appToken: xapp-...    # Socket Mode app token
    botToken: xoxb-...    # Bot user OAuth token
```

### Which messages are answered

- Every direct message.
- In a channel, a message that mentions the app.
- In a channel thread, a reply without a mention only when the app is already part of the thread: it
  was mentioned there, it posted there, or a session exists for the thread. This holds across a restart.
- Other channel messages are ignored.

### Thread Mapping

Slack messages are mapped to sessions based on conversation context. `slack` in the key is the
connector instance id.

| Slack Context | Session Key | Session Behavior |
|---|---|---|
| Direct message | `slack:dm:<userId>` | One session per DM user |
| Mention in a channel | `slack:<channelId>:<messageTs>` | The answer starts a thread under the message |
| Reply in that thread | `slack:<channelId>:<threadTs>` | One session per thread |
| Reaction on a message | `slack:reaction:<channelId>:<messageTs>` | One session per reacted-to message |

### Reactions

While it works on a message, the app marks it:

- :eyes: while the turn runs, removed when the turn ends
- :hourglass_flowing_sand: instead, while the turn waits for a usage limit to reset
- :clock1: on a message that arrived while an earlier one was still being worked on

There is no reaction for success or failure.

A reaction an allowed user adds to a message is an instruction: the agent is given the message and the
emoji, and acts on it.

### Agent Routing

A connector hands all its messages to one agent: the `employee` it names, or {{portalName}} when it names
none. Naming an agent inside a message does not route it. To give two agents a bot each, use named
instances.

## Named Instances

`connectors.instances[]` declares connectors explicitly, so you can run several of the
same type — each with its own credentials and its own agent.

```yaml
connectors:
  instances:
    - id: slack-support      # unique connector id
      type: slack            # slack | discord | telegram | whatsapp
      employee: support-lead # optional — who handles messages from this connector
      appToken: xapp-...     # remaining keys are the type's own config
      botToken: xoxb-...
    - id: telegram-ops
      type: telegram
      botToken: ...
```

Both config forms produce the same thing at runtime: a top-level connector
(`connectors.slack`, `connectors.discord`, `connectors.telegram`, `connectors.whatsapp`)
is simply an instance whose `id` defaults to its type. So `connectors.slack` and an
instance with `id: slack` are the same connector — the duplicate is skipped, as is any
entry missing `id` or `type`.

Connector ids are what the rest of the gateway addresses:

- `POST /api/connectors/<id>/send` and the `send_connector_message` company tool. Their optional
  `thread` posts into a thread: the first message's `ts` on Slack, the thread's channel id on Discord
- the `## Available connectors` list in every session's context
- `POST /api/connectors/reload`, which stops every running connector and restarts it
  from the current `config.yaml` — regardless of which form declared it

## Other Platforms

Slack, Discord, Telegram and WhatsApp are implemented (`type: slack | discord | telegram | whatsapp`). The connector interface is designed for additional platforms:
- **iMessage**: not implemented; would be macOS-only via an AppleScript bridge
- **Web UI**: Built-in, served by the HTTP server
- **CLI**: not implemented as a chat connector
