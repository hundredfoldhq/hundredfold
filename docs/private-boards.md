# Private boards

A private board is a Todo board that only the people and agents on it can read. To everyone else it doesn't exist. Everyone
also has a personal board, which is always private and theirs alone.

Privacy here is between people who use the app, and it guides what agents see. It does not hide anything from whoever runs the
machine. Read [What it does not stop](#what-it-does-not-stop) before you rely on it.

## Use your personal board

Open the board menu under **Todos** and choose **Personal**. The first time you do, the board is made.

Every Todo on it is yours. You can't share it, and no agent works on it except [your own](#make-agents-of-your-own).

## Make a private board

Choose **New board** in the board menu and give it a name. It starts private, with you as its owner.

To make an existing board private, open it and turn on **Private**. Turning it off shows its Todos to everyone who can read boards, so you
are asked first.

A person with a board role, who is not an instance owner, can make private only a board they created.

## Choose who is on it

- **People:** press **Share board** and invite them. Only an owner of the board can. The roles are the same as on [any shared board](people.md#what-each-role-can-do).
- **Agents:** the agents of the board's department are on it. To add another, press **Share board**. An agent you add can read and change
  the board's Todos and be given them to work on.

An agent that isn't on the board can't find its Todos, and work on the board can't be given to it.

## What happens to a chat that reads one

When an agent reads something from a private board, its chat becomes private to that board's people from then on. The same goes for the
chats it messages or hands work to, and for a chat given the text of its message by a
[reply on Telegram](connectors.md#write-to-one-agent). If a chat has gone missing for somebody, this is usually why. It applies to the
chat a board member has with [their own agent](#let-a-board-member-have-agents) too: take them off the board and the chat is gone from
their view until they are back on it.

Such a chat can no longer save to shared [memory](memory.md#after-a-chat-has-read-something-private). Of what it writes, only
memory is limited, and it can't ask a question in its own chat when neither the operator nor any other instance owner is on the
board. The agent is told to keep what it read to itself, and Hundredfold does not check what else it writes, so it could still
repeat it in a comment, a note or a message elsewhere.

## Make agents of your own

An instance owner can have agents that work for them alone, on their personal board. A personal agent reads what you can read, your
personal board included. Nobody else can start it, message it or give it work.

1. Open your personal board and press **Agents on this board**.
2. Press **Add an agent**. Say what it is called and what it does, and choose an engine and model.
3. Give it a Todo from that board with the **Agent** field and press **Dispatch**, or open a chat with it.

![The Agents on Personal dialog, listing one agent with Change and Remove buttons and an Add an agent button](../assets/docs/private-boards-agents.png)

- You start it, or your other personal agents do. A board hook on your personal board, a repeating Todo there and your calendar's scheduler
  can too. Cron jobs and [Auto-Dispatch](auto-dispatch.md) never do. A chat app does only when you name the agent in your own
  [one-to-one Telegram chat](connectors.md#say-which-account-is-yours).
- It can talk to the company's agents and tell them what they need to help you. How much it tells them is up to its instructions.
- Its description is kept out of the app for everyone else. Its name is not.

If the instance has more than one owner account, first
[say which account is the operator](sign-in.md#say-which-account-is-the-operator). Until then you can't add personal agents.

## Let a board member have agents

Someone you have shared a board with can have agents of their own, once an instance owner allows it. These agents work on that person's
personal board only. They use the company's AI account, and you set what they may cost.

1. In **Settings > People**, press **Agents** beside the person.
2. Enter a limit in US dollars for each month. There is no default.
3. Tick the engines and models they may use, and choose the Claude account they run on. They are offered the models you tick (for
   opencode, those of them it lists). An agent saved with a short name such as `sonnet` runs as one you ticked, or not at all.
4. Press **Allow their agents**.

They then add up to ten agents under **Your agents** in their account menu, chat with them, and start them on Todos on their personal
board.

These agents are held much more tightly than yours:

- They run on **Claude and opencode only**. For opencode it has to be in [server mode](engines-opencode.md).
- They have Hundredfold's own tools and nothing else: no shell, no files on the machine and no browser.
- Each new version of an engine is tested once before it may run them. That takes a few minutes and about a hundred short model turns
  for each engine, on the company's account. Until it passes, the person is told to try again later.
- A person has at most two of their agents' turns running at once.

**The limit** counts their chats, their Todo work and their [scheduler](calendar-scheduler.md) runs. It is checked before each turn, so the
last one can take them a little over. If a turn's cost can't be worked out, their agents stop until the month ends or you save the limit again. You are
[told](alerts.md) when either happens. On a subscription the cost is an estimate.

In the same place you can see what each person's agents cost and how often they ran, stop them, or press **Turn off**. You can't read what
was said.

## What other people can see

| | Who can see it |
|---|---|
| Todos, comments and files on a private board | The people and agents on it |
| What is in the board's [memory store](memory.md#private-and-personal-stores) | The people and agents on it, and chats acting for one of them (a chat started on a Todo, on that Todo's board alone) |
| A chat that has read something from it, and the files in that chat | The people and agents on it. A file that was also given to another chat can be opened by whoever can open that one |
| That the board exists, its name, and who is on it | The people and agents on it. Not other instance owners |
| The agents of a department whose board is private | Everyone, in the organisation. Their department is left out for anyone not on the board |
| What work on it costs | Instance owners, in [Statistics](statistics.md), as totals with no titles or text |
| Time it takes on a shared calendar view | Others see it as busy, with no title |

An instance owner can still get in on purpose, by making a reset link for the person and signing in as them. Deleting somebody's
account hands their private boards, but not their personal board, to the operator if nobody else owns them.

## Memory

While [memory](memory.md) is on, a private board has a store of its own, and your personal board has your personal store. Only those
on the board read it. A chat that has read it, or anything else private, saves to shared memory no more. See
[Private and personal stores](memory.md#private-and-personal-stores).

Opening a private board opens its store too: chats of that department then recall what is in it.

## What it does not stop

- **A name that is taken.** A new board with the same name as a private one gets a number at the end of its address, such as `plans-2`.
- **A name guessed right.** Somebody who types the exact name into a request that is refused can tell from the answer that a private
  board goes by it.
- **The configuration.** If the settings file names the board, in the list of allowed departments or in a [board hook](board-hooks.md),
  every instance owner can read it there.
- **The number of a Todo you move off it.** It keeps the letters it began with, which come from the board's name.
- **The person who runs the machine.** They can open the database and read everything.
- **An agent with a shell.** It can read files on the machine, other chats' records included, whatever board they came from.
- **An agent repeating what it read.** It is asked not to, and nothing checks.
- **An agent answering in a chat app.** Its answers go to the Telegram, Slack, Discord or WhatsApp chat it was asked in, private
  content included, for whoever is in that chat. That can be somebody who can't open the agent's chat in Hundredfold. See
  [Write to one agent](connectors.md#write-to-one-agent). Private *memory stores* are narrower: only
  [your own one-to-one chat](memory.md#private-memory-in-a-chat-app) reads them, and any other chat in an app also can't
  open a chat that has read a board with a memory store in use.
- **The log, custom apps and the terminal.** These are not sorted by board, and instance owners can open them.
- **What a chat was told while the board was open.** Making a board private closes the chats of its Todos. A chat whose Todo had
  already moved to another board stays open, with whatever it was told. A chat that was closed opens again if its Todo later moves
  to an open board, unless the private board has [projects](projects.md), archived ones included: then it stays closed.
- **Anything already copied out**, such as a calendar entry synced to Google.

If you need somebody not to be able to read something, don't make them an instance owner, and don't rely on a private board against
an agent that has a shell.

## Related

- [People](people.md)
- [Sign-in](sign-in.md)
- [Calendar privacy](calendar-privacy.md)
- [Security](security.md)
- For contributors: [how it works](internals/private-boards.md)
