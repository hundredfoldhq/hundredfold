# Security

Hundredfold runs AI agents on your computer with your permissions. This page says what it protects, what it doesn't, and what is left to you.

The short version:

- **It controls who can reach it.** Sign-in is on by default and only your own machine can connect.
- **It does not contain the agents.** An agent can do what you can do in a terminal.
- **Most limits on agents are guard rails, not walls.** They stop accidents and keep work tidy. They don't stop a program that sets out to
  get round them.

## Agents run as you

Every engine starts with its own permission questions turned off, because nobody is there to answer them. So an agent can run any command, read and
change any file your user account can, and use any sign-in it finds there, such as your SSH keys or a cloud account.

If that is too much for your machine, change what the user account can reach:

- Run Hundredfold under a separate user account, or on a machine or virtual machine of its own.
- Or use [Docker](docker.md), where agents see the container and the folders you share with it.
- Don't keep credentials there that agents don't need.

Running an agent [on another machine](remote-execution.md) moves the work there. It is not a sandbox either: the agent has the permissions
of the user it signs in as.

## What agents read can steer them

An agent can't reliably tell your instructions from instructions written inside a web page, an email, a file, a Todo comment or a chat message. Someone who
can put text in front of an agent may be able to make it do something.

- Treat everybody who can message a [connector](connectors.md#choose-who-can-use-it) as somebody who can use your terminal. Always set
  `allowFrom`.
- Anyone you [share a board](people.md) with can write comments that an agent later reads.
- An [app's webhook](apps.md) can pass on whatever a stranger sends to it.
- The more an agent can both read from outside and do inside, the greater the risk. Give a [browser](mcp-servers.md) only to agents that
  need one.

## The command safety policy

Hundredfold refuses a few kinds of shell command that are almost always a mistake:

- Deleting a whole home folder, the root of the disk, or a system folder, with `rm`.
- Formatting or overwriting a disk.
- A command that names a secret file, such as an SSH key or a `.env` file, together with a program that sends data over the network.

It is always on, and it applies to **Claude and opencode only**. Other engines run without it.

It reads the text of the command and nothing more. A script, another programming language or a different spelling gets past it, and on Claude
a command runs unchecked if the gateway can't be reached. It can also refuse a harmless command that mentions one of these things. Treat it as a
seat belt, not a barrier.

## Departments

You can confine a department's agents with `scope: scoped` or `scope: dedicated`. Through Hundredfold's tools they then reach only that department's
Todos, colleagues, chats and notes. Its agents must run on Claude or opencode.

It does not confine their shell. Such an agent can still read other files on the machine if it tries. Don't use a department to hold
something its agents mustn't see. See [Departments](departments.md).

## Private boards

A private board hides its Todos from other people in the app, and from agents that aren't on it. It does not hide them from whoever runs the machine, or
from an agent that reads files with its shell. See [What it does not stop](private-boards.md#what-it-does-not-stop).

The agents of a board member are the exception to most of this page. They have no shell, files or browser. See
[Let a board member have agents](private-boards.md#let-a-board-member-have-agents).

## Apps and added tools

- **A custom app has full authority.** It can do anything the gateway can. Hundredfold keeps a broken app from stopping the rest, but does not
  sandbox it. An app stays off until you turn it on. Read it first if you didn't write it. See [Custom apps](apps.md).
  The Linux and phone apps do run an app's page in a sandbox, to keep it away from the installed app's own sign-in and files. The app's
  server functions are not in it.
- **An added MCP server** that runs a command is a program running as you. See [Extra tools for agents](mcp-servers.md#before-you-add-a-server).
- **A skill** is instructions an agent follows. Read one from the internet before you install it. See [Skills](skills.md).
- **A board hook** can run a command whenever a Todo changes. See [Board hooks](board-hooks.md).

## Who can connect

By default the gateway listens on `127.0.0.1`, so only programs on the same machine can connect, and they have to sign in. See
[Sign-in](sign-in.md).

To use it from elsewhere, from safest to least safe:

1. **A private network**, such as Tailscale or another VPN.
2. **A tunnel or reverse proxy** with HTTPS, and a sign-in of its own in front. See [Behind a tunnel or proxy](behind-a-proxy.md).
3. **Listening on your local network**, with `gateway.host`. The connection isn't encrypted, so anyone on the network could read it, sign-in
   included.

Don't put the gateway's port straight on the internet. And never turn sign-in off on an address other machines can reach.

The person who gets in matters as much:

| Who | What they can do |
|---|---|
| A paired browser, or an instance owner | Everything, including running agents and opening a terminal |
| A board member | Their boards, their calendar, and agents of their own if you allow it |
| Somebody allowed on a connector | Give instructions to an agent, as you |
| An email allowed on the [Claude connection](remote-mcp.md) | Read what you read, and start agents |

## Where secrets live

Everything is in the instance's folder, `~/.hundredfold`. Setup makes it readable by your user account alone, and every save leaves
`config.yaml` that way. Hundredfold does not encrypt it.

| Where | What is in it |
|---|---|
| `config.yaml` | Connector tokens, and any key you typed in |
| `gateway.json` | The gateway's own access token. Whoever has it is you |
| `auth-devices.json` | Your paired browsers |
| `.whatsapp-auth/` | The link to your WhatsApp account |
| `secrets/` | Keys Hundredfold stores for you, such as Google Calendar's |
| `sessions/` | Every chat, including anything secret that was said in one |

Hundredfold won't attach or serve the credential files above, the session database, its copies, your [backups](backups.md), the working
files of a restore or the files of people's notes (`human-notes/`), which only those who may read a note are given. That
covers its own file reads and attachments, not what an agent can open itself.

Your engines keep their sign-ins in their own folders, such as `~/.claude`.

- Keep a key out of `config.yaml` where a setting accepts an environment variable, such as `"${BRAVE_API_KEY}"`.
- Don't put `~/.hundredfold` in a public repository or a shared drive.
- [Backups](backups.md) contain these secrets too. Store them as carefully.
- Hundredfold hides tokens and passwords it recognises in its logs. It can miss one, so read a log before you share it.
- Agents run as you, so they can read this folder.

## Where your data goes

Hundredfold stores your data on your machine. What an agent reads and writes also goes to the company behind its engine, under your agreement with
them. A connector sends its messages through Slack, Discord, Telegram or WhatsApp.

## A sensible setup

1. Leave sign-in on, and reach your instance over a private network.
2. Set `allowFrom` on every connector.
3. Run Hundredfold as a user that has only what agents need.
4. Keep important files in version control or [backed up](backups.md), somewhere agents can't change them.
5. Make somebody an instance owner only if you would give them your computer.
6. Set a [spending cap](spending-caps.md), and don't treat it as a hard limit.

## Related

- [Sign-in](sign-in.md)
- [People](people.md)
- [Private boards](private-boards.md)
- [Run it in Docker](docker.md)
