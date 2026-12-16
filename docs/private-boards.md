# Private boards

A board can be private. Every user also has a personal board, which is always private and theirs
alone. This page says what the gateway enforces about a private board, and what it cannot.

## Who is on a private board

- A user with a role on it. On a personal board, its owner and nobody else.
- An employee of its department, or one its owner added. A personal board has no department
  employees: only the ones its owner added. Adding one to your personal board also [opens your
  calendar](calendar.md#add-an-employee-to-your-personal-board) to it, with the titles of your
  Google events.
- A session, through its employee, or through the person it acts for. A session a person starts
  acts for them, a spawned or delegated one for whoever its parent acts for, a dispatched one for
  the Todo's person on that board only. Cron, hook and board-walk sessions act for nobody.
- The operator, when the operator (or an instance owner) made the board private, or no other user
  owns it.
- The Todo Dispatcher the gateway starts for a Todo reads and acts on that one Todo, and nothing
  else on the board.

Nothing on a personal board is given to an employee, by any route. Its Todos carry `personalBoard`,
by the board of their root, and the app then offers no Dispatch, Dispatch later, auto-start, agent or
mention on them. An agent a Todo had before it moved there can still be taken off it.

The person on a personal board is always its owner, for every Todo there: a new one, an occurrence of a
repeating Todo, one moved onto the board, a sub-Todo, and every Todo below a root that moves. It is shown
with no picker and no Remove, and a change to it is refused, not ignored (`422
todo_person_fixed_on_personal_board` on the edit route, `409` with the same code on the member route).
Naming the owner again changes nothing, and clearing an agent leaves the owner as the person. A Todo moved
off the board keeps its person, who can then be changed. Upgrading fills it in once for the open Todos
already there; it writes no event and changes no closed Todo.

A remote MCP call acts for the account behind its verified email. An allow-listed email with **no
account acts as the operator**, so `gateway.remoteMcp.allowedEmails` is a trust list: add only
people who may read everything the operator reads. See [Remote MCP](remote-mcp.md).

To add or remove an employee, open the board and press **Employees on this board**, or **Share board**
where the board can also be shared with people. Only the board's owner can. A board member can choose
only employees that have worked on a board they are on.

## A board a member made private

A board member may make private only a board they created, or their personal board. A board's
creator can remove anyone, including the instance owner. In day-to-day use the instance owner
cannot open or take over such a board, or get back into one its creator removed them from: the
operator's sharing routes answer 404, and its last owner cannot be removed or demoted
(`409 last_owner`).

Three deliberate account-admin actions do give the instance owner access, by design:

1. **Deleting the member's account.** A board they made private, other than their personal board,
   then falls to the operator if no other member owns it.
2. **Promoting the member to instance owner.** The boards they made private, other than their
   personal board, are then the operator's too.
3. **Issuing the member a password-reset link** and signing in as them.

Only a deleted member's personal board stays out of reach in the app. Recovering it takes the
host's own shell and database. Privacy holds against agents and other users, not against whoever
runs the machine.

## What the gateway enforces

**Reading.** Someone who is not on a board finds nothing of its Todos in lists, searches, trees,
feeds, live updates or the logs of runs, and every route about one of its Todos answers as for a
Todo that does not exist. On a [calendar](calendar.md#privacy) its time shows as busy. Agent
sessions on the board leave private boards out of their lists and searches unless they ask for one.

**Giving work to someone on a board you are not on.** Assigning a Todo to an employee moves it to that employee's
board, and delegating does the same, a new task included. If that board is private and you are not on it, the gateway
refuses, because the Todo would leave your sight with no way back for you. The refusal does not name the board.

**Usage and cost totals include private work.** The Statistics page and the cost report show the operator
counts, times and costs by employee, model and day for every session, those on private boards
included. They never name a Todo, a session or a board, or show any text.

**Sessions.** A session linked to a private Todo, or one that has received private content, is
read only by members (and by itself): its transcript, files, queue, waits and the sockets that
stream it, and it is left out of session lists and searches for everyone else.
A scheduler run on a member's calendar is stricter: only that member reads it, whatever boards it
touched. See [Who can open a run](calendar.md#privacy).

Its answers go back to whoever asked, so a session off those boards cannot message it or land a
delegation in it, unless it is the session it reports to or one of its own children.

**A session that has received private content is marked for the rest of its life.** The mark
survives unlinking the Todo, follows a copy of the session, and passes on with what the session
sends: a reply to its parent, a message, a spawn or a delegation. The gateway refuses such a
session, with a reason, and records each refusal in the session:

- writing shared notes, uploading shared files, writing skills, labels or sprints;
- creating or changing a Todo, comment, relation or attachment on a board with a reader who is not
  on the private board (the company board and open boards always have). It may still change how a Todo
  there is scheduled, such as its estimate, if it gives no reason, and change its due or start date when the
  edit is only the date;
- spawning, delegating or messaging anyone who is not on it. It may still reply to the session that
  asked, and start work for the same person;
- putting a name on a schedule, or a reason on something that belongs to a Todo, a repeating Todo or an event, unless
  it is about a Todo of a board it may write to. A title, note or reason on blocked time, days off, a day's change, re-planning or
  lightening a day is allowed: on a member's calendar when that member's personal board is the only private board it has
  read, as it is, and otherwise kept as private words, shown only to people who can read every board it has read
  ([after an agent has read something private](calendar.md#after-an-agent-has-read-something-private));
- sending through a connector, writing a scheduled prompt, and any other write not listed here as
  allowed.

**Work scheduled for later follows the same rules**, when it is scheduled or changed and again when
its time comes. Scheduling a message or a dispatch gets a session nothing it could not do at once.
A message waiting in a session is shown only to people who may read the session that wrote it, and
nobody can schedule one to a member's scheduler run. A scheduled dispatch that would be refused by
then starts nothing, and the Todo's activity says why.

**A question an agent asks belongs to what it is asked on.** One on a private board's Todo, with its
options and its answer, is read and answered by the board's members alone, in the app or on a voice
call; to anyone else it does not exist. A marked session may ask only on a board it may write to. It may not
ask in its own chat if the operator cannot open that chat, since nobody else answers there. An
agent that has left the board by the time of the answer is not told it: the answer goes to the
Todo's owner, if the board is open to them.

**A terminal or a voice call closes when its session closes to you.** That happens when the session
is given a private board's content while you have it open, or when you lose the board: you are taken
off it, it is made private, or your account is disabled. You are told that you no longer have access.
Nothing more is shown, read out or sent, and nothing you type or say reaches the session.

**Stopping a session** you may not read says whether it was running and how many background tasks
it had, and nothing of what they were. The Limits page does not name a stopped session you may not
read: it says there are some, and trying the login again restarts them with the rest.

**The remote MCP connector is the one exception, for writing.** It is a single session for each
person, used by all their conversations, so a mark for life would stop it writing for good. It may
not write as above for 60 minutes after it last read a private board's content, each new read
restarting that hour, and the refusal says when writing opens again. In that hour it cannot schedule
a message either, to anyone, since the message would go out after the hour had passed. Who may read what it received
does not change.

**Live updates.** A calendar's change events reach only the person whose calendar it is, and name
no Todo.

Turning a board private or open again takes effect on the next request. While no board is private,
none of the above does anything.

## What the gateway cannot enforce

These are bound by the session's instructions only:

- **What a remote connector's client remembers.** Once the hour has passed, a conversation that read
  private content may still hold it, and the gateway no longer refuses its writes.
- **An engine's own memory.** What a session remembers in Claude's, Codex's or another engine's
  local store is outside the gateway.
- **Files on the host.** A session with a shell can write what it read to any file it can reach,
  and can read another session's files there, including engine transcripts.
- **The network.** A session with a shell or a browser can send what it read anywhere.
- **The host files API, plugins and the gateway log.** The gateway does not sort files by board. A
  plugin keeps what it is given, and log lines can name Todos.
- **Anything already synced out.** A work block [synced to an external
  calendar](calendar.md#what-is-read-and-written) carries its Todo's title there, and whoever that
  calendar is shared with reads it.

**The instance owner can read the database.** Privacy here is between users of the app, not against
the person running the host.

Separate memory stores for each board or department are not part of this.
