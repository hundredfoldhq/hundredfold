# Memory

Memory is what your agents keep from one chat to the next: short facts such as "the support team answers refunds within two
days". Hundredfold decides where each one is filed and who can recall it, so you don't have to tell each agent. The words are
kept in Hundredfold's database, and a [mem0](https://github.com/mem0ai/mem0) server that you run finds them again by meaning.

Memory is off by default. While it is off, agents get no memory tool and are told nothing about it.

## Before you turn it on

- **You need a mem0 server with sign-in on and a key for it.** mem0 needs a model to turn text into embeddings, usually a paid
  one. Hundredfold calls no model of its own for memory.
- **Hundredfold's [sign-in](sign-in.md) must be on.** It is, unless you turned it off. With it off, memory stays off and the
  [log](logs.md) says why.
- **The [Memory page](#the-memory-page) shows what is stored**, and lets you correct it. An agent sees only what its chat may
  recall.
- **A chat's memory follows its work.** A chat of an open department's agent that was started on another department's Todo, by
  dispatch or delegation, reads and writes that department's memory, a scoped department's too. Only a
  [dedicated department](departments.md#close-a-department-off) and a [private board](private-boards.md) keep other departments'
  agents out of their store.
- **It does not stop an agent that sets out to get round it.** Read [What it does not stop](#what-it-does-not-stop).

> **Copying an instance?** Before you start a copy of a home folder, including a backup restored on a second machine, turn memory
> off in the copy's `config.yaml`, or point it at a different mem0 server. The copy remembers which entries on the server are
> its own, so it would change and remove the original's.

## Set it up

### 1. Run mem0

Follow mem0's [server instructions](https://github.com/mem0ai/mem0/tree/main/server). With Docker it comes to this:

```bash
git clone https://github.com/mem0ai/mem0
cd mem0/server
cp .env.example .env
```

In `.env`, set:

| Setting | Value |
|---|---|
| `POSTGRES_PASSWORD` | A password for mem0's database |
| `ADMIN_API_KEY` | A long random key, such as the output of `openssl rand -hex 32`. This is the key Hundredfold uses |
| `JWT_SECRET` | Another long random value |
| `AUTH_DISABLED` | `false` |
| `OPENAI_API_KEY` | Your key for the embedding model |

Then start the server and its database. Hundredfold does not need mem0's own dashboard:

```bash
docker compose up -d mem0
```

It listens on `http://localhost:8888`. Check that it asks for the key. The first command must print `401` and the second `200`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' 'http://localhost:8888/memories?user_id=test'
curl -s -o /dev/null -w '%{http_code}\n' 'http://localhost:8888/memories?user_id=test' -H "X-API-Key: <your key>"
```

mem0's compose file also publishes ports on every network interface. Keep them behind a firewall.

The key reads and changes everything on the server. Give it to Hundredfold and nothing else: if your agents used mem0 directly
before, take mem0 and its key out of their tools and instructions.

### 2. Point Hundredfold at it

Put the key in the environment of the gateway, for example in the service that starts it, as `MEM0_API_KEY`. Then add this to
`~/.hundredfold/config.yaml`:

```yaml
memory:
  enabled: true
  backend:
    type: mem0
    url: http://localhost:8888
    apiKey: "${MEM0_API_KEY}"
```

| Key | What it is |
|---|---|
| `memory.enabled` | `true` to turn memory on. Default `false` |
| `memory.backend.type` | `mem0`, the only kind |
| `memory.backend.url` | The server's `http` or `https` address, with no user name or password in it. Use `https` if the server is on another machine: the key and your entries are sent to it |
| `memory.backend.apiKey` | The key, or the name of the variable that holds it, as `"${NAME}"`. A named variable is not passed on to agents |

A change to these applies without a restart. A new environment variable reaches the gateway only when you restart it from
where the variable is set.

### 3. Check that it works

Look in the [log](logs.md) for this line:

```text
memory: the backend is ok
```

If you see something else, this is what it means:

| The log says | What to do |
|---|---|
| `memory is off because of problems: …` | Fix what it names, such as a missing address, a variable that is not set, or sign-in turned off |
| `the backend is open` | The server answers without a key, so Hundredfold sends it nothing. Set `AUTH_DISABLED=false` |
| `the backend is unauthorised` | The server refused your key |
| `the backend is down` | The server can't be reached at that address, or what is there answers unexpectedly, such as with a `404` |
| `a put job failed and is retried in …` | An entry could not be sent. Check mem0's own log, for example for a wrong `OPENAI_API_KEY` |

Then try it. In a **new** chat, say:

> Save to memory that our release day is Thursday.

The agent names the store it saved to. In another new chat of the same department, ask when the release day is.

The `backend is ok` line does not try the embedding model, and recall by words can answer this question without it. After
saving, check the log for `a put job failed`.

A chat that was already open is told about memory with its next message, including how to reach it while it has no tool for it.
The tool itself joins the chat when its engine next starts, which for Claude Code can be a long time.

## The Memory page

While memory is on, **Memory** is in the rail after **Engines**, under **More** on a phone, and beside **Calendar** for a board
member. Pick a store at the top, or look across all the stores you can read.

| Section | What it lists |
|---|---|
| **Entries** | Everything that is live. Search by meaning, or filter by kind, writer, date, strength, project, and source Todo or chat |
| **Pinned** | [Entries that are given to new chats](#pinned-entries), never fade and are never archived by themselves |
| **Review** | What is waiting for your decision: [suggested moves, entries that look personal and duplicates](#review) |
| **Archive** | Entries that are no longer recalled, which you can restore |
| **Activity** | What was written and changed, and every refused request, without the text that was refused |

Open an entry to read it, see where it came from and every change made to it, and:

| Action | What it does |
|---|---|
| **Edit** | Change the text, or whether it is a `fact` or a `log`. If somebody else saved first, you see their text beside yours and choose. Unsaved words are kept in that browser tab |
| **Move** | Put it in another store. It keeps its history, but not a pin. Moving it out of a [private store](#private-stores-on-the-page) asks first |
| **Archive** and **Restore** | Take it out of recall, and bring it back at full strength |
| **Pin** | Stop it fading, and [give it to every new chat](#pinned-entries) that recalls the store |
| **Delete for good** | Archived entries only. The text leaves the entry, its history and search, and Activity keeps a line saying who deleted it. This cannot be undone, and copies may remain on the mem0 server, in [backups](backups.md) and in chats, and traces of the text in unused space in the database file until it is overwritten, so change a password or key that was saved by mistake. On a large store it takes some seconds, and the gateway answers nothing else meanwhile |

**Add** writes an entry of your own to a store you pick.

How strong an entry is shows as a word: **Strong**, **Fading** or **Nearly archived**. An entry gains strength each time an
agent recalls it, or when you edit or restore it. Reading it on the page doesn't count.

While the mem0 server can't be used, the page still lists and edits everything, and says that search matches words only. It
tells the operator why.

### Review

**Review** lists three kinds of suggestion, and the number on the tab says how many wait. Filter by kind, or pick a store
at the top to see only its entries. Where suggestions come from is under [Sort an existing bank into stores](#suggest-where-entries-belong).

| Kind | What it shows | What you can do |
|---|---|---|
| **Move** | The entry, the store it is in and the store suggested | **Accept**, **Change…** to another store, or **Reject** |
| **Looks personal** | The entry. No store is suggested | **Choose store** to move it, or **Keep here** |
| **Duplicate** | The older entry, which stays, and the newer copy | **Accept** to archive the newer copy, pinned or not, or **Reject** |

A pinned entry is marked **Pinned** on its row. A rejected suggestion isn't made again unless the entry's text changes.

To decide several at once, tick them and use **Accept**, **Change destination…** or **Reject**. **Select all** ticks what
is loaded; where there is more, it says so, and **Load more** brings the rest. One go takes at most 5,000. A bulk accept
skips entries with no suggested store, and a change of destination skips duplicates. The page then says how many were
done and skipped, and marks beside its row each one that was not done, and why.

A move takes a [pin](#pinned-entries) off. Where accepting or changing would move a pinned entry, the page says so first.

If accepting or changing would move anything out of a [private store](#private-stores-on-the-page), the page first names
who will be able to read it. Nothing at all is done until you say yes, your rejections included.

You are only shown a suggestion when you can read both the entry and the store it suggests. A board's viewer sees its
suggestions and can't decide them. Nothing announces a new suggestion: it shows the next time the list is read, which is when
you open the tab, come back to the window or decide something, and also when anything in memory changes. If someone else
decides one first, yours says there was nothing left to decide.

### Private stores on the page

The page shows a [private store](#private-and-personal-stores) with a lock, and only to the board's members. That includes your
personal board's store; owner accounts that share the operator share that board and its store. The operator sees nobody else's:
not the store, its entries or counts, nor what Activity says happened in it.

Each private store says on the page who reads it, agents among them, and your personal store links to **Agents on this board**,
which lists the agents on your personal board.

Moving an entry out of a private store shows it to whoever reads the store it goes to, so the page names those people first and
moves it only when you confirm. People you share no board with are counted rather than named. Moving an entry into a private
store asks nothing, and moving between two private stores is a move out of one.

If you lose access to a store, what you have open from it goes, and so do your unsaved edits of its entries.

### What a board member sees

A board member sees the stores of the boards they are on, their personal board's among them, never the company's.

| Role on the board | On that board's store |
|---|---|
| Viewer | Reads |
| Collaborator or owner | Also adds, edits, moves between two stores they can write to, archives, restores and pins |

Deleting for good is the operator's in the company store and open boards. In a private store it is for the board's owner, and
in a personal store for the person whose store it is. A member is told the names of the people they share a board with, and everyone else is
"A member".

## Where an agent writes

There is one **company** store and one store for each department. The store of a department whose board is
[private](private-boards.md) is private too, and everybody's personal board has a **personal store**. Each chat writes to one
store, chosen by the first rule that applies:

| The chat | Writes to |
|---|---|
| has read something private | a private store, or nowhere: see [Private and personal stores](#private-and-personal-stores) |
| belongs to an agent in a [closed department](departments.md#close-a-department-off) | that department |
| was started on a dedicated department's Todo, and its agent is not one of that department's | none: it has no memory, and is told so |
| was started to work on a Todo, by dispatch or delegation | the department whose board the Todo was on then, or the company for the company board |
| belongs to an agent in a department | that department |
| is anything else | the company |

It recalls from that store and the company store. To save something for everyone, an agent writes to `company` by name. It can
name no other open store, but which store is its own follows the work. It can also name the private stores it is allowed to read.
Say support is an open department: a chat of its agent that was started on a Todo of another department's board gets that
department's store, not support's. Delegating such a Todo into a chat later never gives it another store.

**Closed departments share the company store too.** Their agents recall it and can write to it.

About the Todo rule:

- It is the Todo the chat **started** on. Delegating another Todo into the same chat later, commenting, reviewing or the agent
  starting a Todo itself never gives the chat another store. A [cron job's](cron.md) Todo doesn't count.
- The board is the one the Todo was on as the chat's first turn started. Moving or deleting the Todo afterwards never gives the
  chat another store, whoever does it. A new chat on a moved Todo gets the new board.
- Delegating a Todo can itself move it, to the department of the agent it is given to. The chat then starts on that board.
- A chat whose first turn started while memory was off takes no store from its Todo, even once memory is on. Its agent's
  department applies, or else the company. A chat that started with memory on keeps its store when you turn memory off and on
  again.

A rule that would give a chat a private store it may not read doesn't apply to it, and the next one is tried.

Each chat's instructions have a **Memory** section: the store it writes to and why, what it recalls, the private stores it may
read by naming them, whether it can file something in a person's store, and what reading one would stop it doing. It says nothing
of a private store the chat may not read. That can change while the chat runs, for example when:

- a board is made private or opened again, or the chat's Todo moves onto or off a private board;
- the chat reads something private, or is given a private board's Todo;
- memory is turned off and on;
- the agent moves to another department, or a department is made dedicated.

The next message to the chat then carries one line, starting `[Memory changed]`, that says what applies now. A chat that has
just read something private, itself or by being sent it, is told that it is private from then on and where it can still save.
A running chat is not told when it gains or loses another private store it may name. A new chat's section lists them, and
asking for one it may no longer read is refused as if it did not exist.

Some chats keep the instructions they started with, so that line is all they are told: a Claude Code chat while its process is
running, and chats on opencode and other engines that read instructions only when a conversation starts. The next message says it
again after `/clear` or a compaction by Hundredfold, and Claude Code is given it back after a compaction of its own. Another
engine that compacts a chat by itself may drop it. What the chat writes still goes to the right store, and the answer names it.

A copy of a chat keeps its memory rules. One made before Hundredfold had memory stores has no record of the Todo its source
started on: if that Todo is a dedicated department's, the copy can save to the company store, so archive such copies before you
turn memory on.

A department's projects share its store. Recall prefers entries from the chat's own project.

## Private and personal stores

The store of a [private board](private-boards.md) is read by whoever is on the board, and nobody else: the people on it, the
board's agents, agents you add to it, and chats that act for one of those people. So a chat you start can read your personal store.
A chat started on a Todo acts for the Todo's person on that board alone,
so it doesn't open their personal store from any other board.
An agent of a [closed department](departments.md#close-a-department-off) reads only its own department's private store, whoever it
works for. Being an instance owner does not by itself open one (on an instance with several owner accounts, first
[say which is the operator](sign-in.md#say-which-account-is-the-operator)). Membership of the board is the only rule: switching off somebody's
account does not close their personal store to agents that were added to their board.

**In a chat app, only your own one-to-one chat reads private stores.** This holds for Slack, Discord, Telegram and WhatsApp. A chat
there uses private stores only when it is your own direct message with the bot, from the account the connector's
[`operatorId`](connectors.md#say-which-account-is-yours) names. In a group or a channel, and for anyone else
[`allowFrom`](connectors.md#choose-who-can-use-it) lets in, an agent reads no private store, yours or a private board's, and
sees no private pins. It still saves where it would have saved: an agent of a private board writes to that board's store
without reading it back. See [private memory in a chat app](#private-memory-in-a-chat-app).

**Reading is deliberate.** A recall that names no store leaves private stores out, unless the chat has already read one or is
private from the start. A chat reads one by naming it. What it gets is marked private, and the chat is private from then on.

### Private memory in a chat app

The rule follows a chat wherever its messages go. An agent's chat that a group, a channel or somebody else has written in is
closed to private memory, and so is any chat it messages or hands work to, a copy of it, and a chat that gets its reply.
Once closed by somebody else's words it stays closed. Send `/new` in your own chat to start a clean one. A chat that was
already open before you updated Hundredfold counts as closed too, so send `/new` there once.

A chat that an [app](apps.md) starts can't read private memory either, whoever called the app, and nor can what it starts.
Such a chat also can't message, hand work to or start your [personal agents](private-boards.md#make-agents-of-your-own), and
they can't message it, even with memory off.

Changing `operatorId` counts at once, for chats already open as well. WhatsApp's "Message yourself" chat is yours without it.

Four things it does not do:

- It doesn't follow words that were passed on. A closed chat can't open, list, search or message a chat that has read a
  private board with a memory store in use, or open that board's files there. The exception is a chat it started itself
  with a group or a channel already behind it, or an app. One it started from somebody else's direct message isn't
  included, though its replies still arrive. Private boards' Todos are read as before, and an entry quoted into a Todo, a
  note or a chat that never read the store can be read there.
- A chat that had already read something private, and then gets a message from a group, still has what it read in its
  conversation.
- It doesn't close what Hundredfold starts by itself: the chat of a Todo or a [cron job](cron.md) that an agent set up
  in a group, or of a [board hook](board-hooks.md), which can run at once.
- An app's message into your own chat doesn't close that chat to private memory, so someone who can use an app from a group
  may be able to have words posted there. The answer stays in your chat.

### After a chat has read something private

It can no longer save to shared memory, or to another board's private store. A new entry, an edit or an archive in the company
store or an open department's is refused, and Activity records the refusal. It saves to the private store instead.

Of what it writes, only memory is limited: its notes, messages, delegations and other boards stay as they were. It is asked to
keep what it read to itself, and nothing checks that it does. In Hundredfold, the chat can be opened only by the board's people, so it also
can't ask a question in its own chat when neither the operator nor any other instance owner is one of them. If it was asked from a
chat app such as Telegram, its answers still go there, private content included, for
[whoever is in that chat](connectors.md#write-to-one-agent).

It can't file anything in a person's personal store either, unless that is the store it saves to.

The same goes for every chat it replies to, messages or hands work to, and for one that is given the text of its message by a
[reply on Telegram](connectors.md#write-to-one-agent). Your [own agents](private-boards.md#make-agents-of-your-own)
are the exception, for your personal board alone: they may pass on what they read there, as you could, and the chat that receives it
is not made private. That chat can save it to shared memory.

This lasts as long as the board stays private.

A chat that has read from several private boards saves to the store whose readers are all allowed to read the others. If there is
none, it can't save at all. Nor can it where the only store it would save to belongs to somebody whose account is switched off.

### Chats that are private from the start

| The chat | Its memory |
|---|---|
| is working on a private board's Todo | it reads and writes that board's store |
| belongs to a [personal agent](private-boards.md#make-agents-of-your-own) of yours | it reads and writes your personal store, and recalls the company's. It can't save to shared memory |

A chat that would file under a private store but has read nothing, such as one of a private department's agent with no Todo, saves
there without seeing what the store holds. It reads it only by naming it.

### Filing something without reading

A chat that acts for you, and has read nothing private, can file something in your personal store, by writing to the store
`personal`. It is told an id and that the entry was stored, and nothing else: nothing already there is compared, merged or changed,
and the chat is not made private. The first one makes your personal board if you have none yet. Work that acts for nobody, such as
a cron job, a hook, or a Todo with no person on it that the board walk starts, can't do this, and nothing goes into the store of
somebody whose account is switched off.

Every write into a private store by a chat that has not read it works this way.

### Opening a private board

Its store becomes an ordinary department store. Every chat that files under that department then recalls what is in it, and
instance owners can read it on the page. Look through the store before you open the board.

### Chats with no memory

Board members' own agents and calendar planning runs have no memory, and neither does the
[Claude apps connector](remote-mcp.md).

## What agents can do

Agents with Hundredfold's [tools](mcp.md) get one called `memory`. An agent without them is told how to use the
[API](#from-a-script) instead.

| Operation | What it does |
|---|---|
| `recall` | Find entries by meaning. 8 by default, up to 25 |
| `write` | Save an entry of up to 4,000 characters, as a `fact` (the default) or a `log`. The store `personal` files it for whoever the chat acts for |
| `edit` | Replace the text of an entry |
| `archive` | Take an entry out of recall |
| `pin` and `unpin` | [Pin an entry](#pinned-entries) of the store it saves to, or take off a pin an agent made |

An agent can edit and archive what is in the stores it recalls from by default, except pinned entries. One that has read
something private can do so only in the private store it saves to, and an entry in a private store is open to it only once it
has read from that store. It can't restore or delete.

An entry that is not used fades. Unused, a fact is archived after about 260 days and a log after about 60. Each recall resets the
clock and slows the fading, up to eight times as slow.

While the mem0 server is down, saving still works and the entries are sent to it when it is back. Recall then matches words only,
and says so.

## Pinned entries

A pinned entry is put in front of a chat instead of waiting to be asked for. Each new chat's instructions list the pinned
entries of the stores it recalls from by default: its department's and the company's, say. Another department's chats don't
see them.

- **The list is short.** It takes at most 6,000 characters. What people pinned comes first, then what agents pinned, each
  newest entry first. An entry that doesn't fit in the room left is
  left out whole, and the chat is told how many were left out. It can still recall them.
- **Each entry is quoted, with who wrote it,** and marked as data rather than an instruction.
- **A private store's pins** reach only the chats that recall that store by default: those that have read something private
  from it, were passed something from it by another chat, or are working on its board, and, for your personal store, your
  own agents' chats. They must also be [allowed to read it](#private-and-personal-stores). A chat you start, or your own
  one-to-one chat in a [chat app](#private-memory-in-a-chat-app), acts for you, so it can read what you can even where its
  agent is not on the board (an agent of a [closed department](departments.md#close-a-department-off) still reads only its
  own). No other chat sees the pins, or how many there are.
- **Who can pin.** You, on the [Memory page](#the-memory-page), wherever you can change the entry. An agent, only in the store
  its chat saves to, and not once the chat has read something private. A chat with no department saves to the company
  store, so it can pin there. **Activity** shows every pin and unpin.
- **Who can unpin.** A pin a person made is a person's to remove. An agent takes off only a pin an agent made, in the same
  store. Pinning what is already pinned changes nothing, so to make an agent's pin yours, unpin it and pin it again.
- **Changing an entry.** An agent can't edit or archive a pinned entry, whoever pinned it. Where an agent pinned it, it
  can unpin it first.
- **Moving an entry takes its pin off.** A pin is for one store's chats. Pin it again where it lands if it belongs in
  front of those too.
- **When a change shows.** A new or removed pin reaches new chats, and an open chat at the earliest after it is compacted.
  Unpinning or deleting an entry does not take its text out of a chat that already has it.
- **Entries you pinned before this version** are now listed in new chats too. Until then a pin only stopped an entry
  fading, so look through **Pinned** after updating.

### Move a state file to pinned entries

If a department keeps standing facts by hand in a note such as `knowledge/departments/<name>/state.md`, the ones every chat
needs can be pinned instead:

1. Take one line that stays true, such as a convention or a decision. Write it so that it makes sense on its own.
2. Save it to the department's store: on the Memory page with **Add**, or ask a chat of that department to save it.
3. Pin it: **Pin** on the entry, or ask the same chat to pin it.
4. Delete the line from the note, so that there is one copy to keep up to date.

Pin what most chats need to know before they start. Save the rest without pinning it, so that it is recalled when it matters,
and keep longer material in the note: the [note tools](notes.md) work as before. Nothing moves a note's lines by itself.

## Why was an agent refused?

| The agent was told | Why |
|---|---|
| "That store is not available to this session…" | It named a store its rules don't give it. The answer says where it writes and what it recalls. It is the same whether or not the store exists |
| "This session carries private content, so it writes to … and nowhere else." | It has read something private, or was sent it |
| "This session carries private content, so it has nowhere to write." | It has read something private, and no store it has read from may take it |
| "Memory is not available to this session, because it works on a Todo of a dedicated department…" | It was started on that Todo, and its agent is not one of the department's |
| "Memory needs to know which session is asking…" | A script called the API with only the gateway's token. See [From a script](#from-a-script) |
| "No such memory entry." | The entry is in a store it can't recall from, or the id is wrong |
| "This entry has changed since it was read." | Somebody else edited it first. The agent is shown the current text |
| "That department is archived…" | An [archived department's](departments.md#archive-a-department) store takes no new entries. A chat that writes to it can still recall from it, and save to `company` by name |

A request refused because of the store, the mark or a dedicated department, and a request for an entry in a store the chat can't
recall from, is recorded without the text that was refused. The [Memory page](#the-memory-page) lists them under **Activity**.

## Notes are fenced too

While memory is on, an agent can't use the [note](notes.md) tools, or the notes API as itself, to create or change a note in
another department's folder (`knowledge/departments/<name>/`) or in another agent's file (`knowledge/employees/<name>.md` and the
folder `<name>/` beside it). An agent of an open department can still read them. Chats with no agent, and you, can write anywhere.

This does not hold file edits. An agent with a file editor or a shell can change the files directly. With Notes off, as they
are by default, that is how agents of open departments write them.

## From a script

A script in an agent's shell can use the same API as the tool, under that chat's rules:

```bash
curl -s "$HUNDREDFOLD_GATEWAY_URL/api/memory/recall" \
  -H "Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN" \
  -H "x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID" \
  -H "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY" \
  -H "Content-Type: application/json" \
  -d '{"query": "release day"}'
```

| Request | Body |
|---|---|
| `GET /api/memory/scope` | none. Answers the chat's store and why, the private stores it may name, and whom it can file for |
| `POST /api/memory/recall` | `query`, and optionally `store`, `kind`, `limit`. A store is `company`, `board:<department>` or `personal` |
| `POST /api/memory/entries` | `text`, and optionally `kind`, `store` |
| `GET /api/memory/entries/:id` | none. Answers the entry and its history |
| `PATCH /api/memory/entries/:id` | `text` or `kind`, and the `version` you read |
| `POST /api/memory/entries/:id/archive` | `version` |
| `PUT /api/memory/entries/:id/pin` | `pinned`: `true` or `false` |

All of them answer `404` while memory is off.

The gateway's token alone is refused: every agent's shell has it, so it doesn't say who is asking.

## Bring in an existing mem0 bank

If your agents already share a bank on the mem0 server, adopt it into a store. The entries keep their ids and nothing is embedded
again. Hundredfold does not export the bank for you. Write a file with one JSON object on each line:

```json
{"id": "5f0c2d9e-…", "text": "Refunds are answered within two days", "createdAt": "2026-03-04", "recallCount": 3}
```

| Field | What it is |
|---|---|
| `id` | **The entry's id on the mem0 server.** Required. Export the server's own ids: with any other, the entry is found by words only until it is edited or `hundredfold memory reindex` gives it a copy on the server |
| `text` | The entry. Required, up to 4,000 characters |
| `kind` | `fact` (default) or `log` |
| `writer`, `sessionId` | Who wrote it and in which chat |
| `createdAt`, `lastRecalledAt`, `archivedAt` | A date, or a time with its zone. `archivedAt` only with `archived: true`, or the line is rejected |
| `strength` | 0 to 1. Default 1. Below 0.05 it is archived at the next daily sweep |
| `recallCount` | How often it has been recalled |
| `archived` | `true` for an entry that should not be recalled |

Turn memory on, then run this on the gateway's machine, in your own terminal. The namespace is the `user_id` the bank is filed
under on mem0:

```bash
hundredfold memory adopt bank.jsonl --namespace team --dry-run
hundredfold memory adopt bank.jsonl --namespace team
```

It goes into the company store unless you add `--store <department>`. A bank can't be adopted into a private store. It lists the
lines it rejects. You can run it again: what was adopted is skipped. One bank goes into one store, and only one instance may
use it.

The file is sent in batches of 500. A dry run counts an id that appears in two batches as two entries. The real run adopts it
once.

## Sort an existing bank into stores

A bank usually arrives as one pile in the company store. Three things help you file it where it belongs: moving many entries at
once, suggestions that you accept or turn down, and two checks that raise suggestions by themselves.

You work through suggestions on the page's [Review](#review) tab. Moving many entries at once by filter, and making a suggestion
yourself, are part of the API and have no page yet. Run the calls below in your browser's developer console, on the Hundredfold
web app, signed in as yourself. The gateway's token alone won't do. Start with this helper:

```js
const memory = async (path, body) =>
  (await fetch(`/api/memory/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
```

### Move many entries at once

Look before you move. With `dryRun: true` nothing changes, and the answer says how many entries match and shows up to 20 of them:

```js
await memory('moves', { to: 'support', filter: { store: 'company', q: 'refund' }, dryRun: true })
```

Then send the same with `dryRun: false`. Only you can do this, not board members or agents.

Say which entries with `ids`, a list of entry ids, or with `filter`, one of the two. A filter takes at least one of these:

| Field | Takes |
|---|---|
| `store` | Entries of this store. Without it, of every store you may change |
| `q` | Entries holding **every word** of it. The page's search also shows entries that only mean something similar, so a move can take fewer than the page lists |
| `writer` | Who wrote them, as an id |
| `kind` | `fact` or `log` |
| `from`, `to` | Written on or after, and up to, a date |
| `archived` | `true` for archived entries alone, `false` for live ones alone. Left out, both move |

- One call moves at most 5,000 entries. `matched` says how many there are, so send it again until it is `0`.
- If a run is cut short, send the same call again. What already moved stays moved and is not moved twice.
- `skipped` lists the ids that did not move, and why. An entry you may not read is `not_found`, like an id that doesn't exist.
- Entries leaving a [private board](private-boards.md)'s store need `confirm: true`, because everyone who reads the target store
  can then read them. A dry run names those readers.

### Suggest where entries belong

A suggestion moves nothing until you accept it. There are three ways to make one:

- **In the file you adopt.** Add `"suggest": {"store": "support", "note": "why"}` to a line. The note is optional. You can run
  the same file again to add suggestions to entries that are already in the store: nothing is adopted twice.
- **One at a time.** `await memory('suggestions', { entryId: 'mem_…', target: 'support', note: 'why' })`. An agent can do this
  too, through the API, for entries it can recall.
- **The checks**, while memory is on. They run in the background and change nothing:
  - An entry in a shared store that **looks personal** is flagged. It is a fixed list of patterns, not a model: "my" with a
    word about family, health, money, home or birthdays, and phone, bank-card and identity numbers. It is sometimes wrong,
    for example about a company phone number. A private store's entry is looked at only once that store is shared.
  - When an agent [files something into a private store without reading it](#filing-something-without-reading), and an
    older entry there already says it, the new one is listed as a **duplicate**. The agent is told nothing, and only the store's readers see it.

### Work through them

The [Review](#review) tab does this. The same over the API:

```js
await memory('review?kind=move&limit=200')
await memory('review/decide', { decisions: [
  { id: 'mss_…', decision: 'accept' },
  { id: 'mss_…', decision: 'change', target: 'platform' },
  { id: 'mss_…', decision: 'reject' },
] })
```

`counts` in the first answer says how many wait of each kind. You are only shown a suggestion when you can read both the entry
and the store it suggests.

| Decision | What it does |
|---|---|
| `accept` | Moves the entry to the suggested store. For a duplicate, archives the newer entry. A personal flag names no store, so use `change` |
| `change` | Moves it to `target` instead |
| `reject` | Leaves it where it is. The same suggestion isn't made again unless the entry's text changes |

A result of `stale` means there is nothing left to decide: the entry was edited, moved or archived since, or it was already
decided. Accepting a move out of a private store needs `"confirm": true`, sent beside `decisions`.

A flag or a duplicate that you accepted or changed is not raised again by the checks while the entry's text stays the same.

A board member can list, suggest and decide for their own boards at `/api/member/memory/`. A viewer can only list.

## Look after the server

- **A new address** in `memory.backend.url` is noticed, and every entry is sent there. With tens of thousands of entries, the
  gateway can stop answering for some seconds while it lines them up. If you move from one address to another and back, the
  server keeps a second copy of the entries until a search comes across it.
- **A server that lost its data** at the same address is not noticed. Run `hundredfold memory reindex`, or
  `hundredfold memory reindex --store <department>` for one store. Do this after restoring a backup too.
- **A large bank.** Above about 10,000 entries, mem0's vector search can return too little for a small store. Turn on pgvector's
  iterative scans, then restart mem0:

  ```bash
  docker compose exec postgres psql -U postgres -c 'ALTER DATABASE postgres SET hnsw.iterative_scan = relaxed_order'
  docker compose restart mem0
  ```

## Backups

Entries are in Hundredfold's database, so [backups](backups.md) include them, and a snapshot holds everything your agents have
remembered. The mem0 server's data is not in the backup and doesn't need to be: after a restore, run
`hundredfold memory reindex` to put the server back in step. An entry written after the snapshot is gone, though mem0 may still
hold its text.

## What it does not stop

Memory's rules hold for agents that use the tool and the API, and for careless scripts.

- **An agent that sets out to get round them can.** Every agent's shell holds the gateway's token, on a remote machine too, and
  elsewhere in the API that token is you. With it an agent can start a chat that acts for you and read it, or invite an account
  that can sign in. On the gateway's machine a shell can also read `config.yaml`, the database and Hundredfold's secrets.
- **An agent can work in another department.** An open department's agent that can create and delegate Todos can start a chat of
  its own on another open or scoped department's Todo, and that chat reads and writes that department's store. Only a dedicated
  department and a private board keep it out.
- **An open department's agent can ask other departments, and read their chats.** It can ask another department's agent, by a Todo
  or a message, and is told what that agent chooses to answer. It doesn't have to ask: it can read other departments' chats, a
  dedicated one's included, with what they recalled in them. Chats on a private board stay closed to agents that aren't on it.
- **The fence around notes has ways round.** It covers the note tools and the notes API, not file edits or shell commands. A call
  made with only the gateway's token counts as you. An agent's chat can also start one with no agent, which may write any note, or
  use an [app](apps.md) that is allowed to create notes.
- **Company memory reaches everyone who can talk to an agent**, board members included.
- **Keeping private things private afterwards is up to the agent.** A chat that has read a private store can't save it to shared
  memory, but can put it in a note, a comment or a message.
- **Private stores are not kept apart from whoever runs the machine.** Their text is in the database, in
  [backups](backups.md) and on the mem0 server with everything else.
- **Archiving and editing delete nothing.** An archived entry stays in the database, and so does the old text of an edited one,
  until you [delete the entry for good](#the-memory-page). Backups and chats keep what they hold even then, and traces of
  the text can stay in unused space in the database file until it is overwritten. If a secret is saved by mistake, change
  the secret.
- **mem0 keeps its own copies.** It records the old text of an edited or removed entry in its history, and logs the new text of
  an edit. Archiving in Hundredfold clears neither. A copy left behind by a crash stays until a search comes across it.
- **A mem0 server reopened without sign-in** is noticed within 60 seconds. Until then it can be sent an entry and the key.
- **Stored text can contain instructions.** Recall and the [pinned list](#pinned-entries) hand it to the agent marked as data,
  which is a request and not a guarantee. A pinned entry is in front of every new chat of its store, and an agent whose chat
  saves to the company store can pin there, so look over **Pinned** now and then.

## Related

- [Departments](departments.md)
- [Private boards](private-boards.md)
- [Notes](notes.md)
- [Configuration](configuration.md)
- [Backups](backups.md)
