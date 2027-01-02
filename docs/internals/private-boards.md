Contributor notes. For how to use this, see [Private boards](../private-boards.md).

# Private boards

A board can be private. Every user also has a personal board, which is always private and theirs
alone. This page says what the gateway enforces about a private board, and what it cannot.

## Who is on a private board

- A user with a role on it. On a personal board, its owner and nobody else.
- An agent of its department, or one its owner added. A personal board's department is its
  person's own [agents](#a-persons-own-agents); agents lent to it before that stay on it
  and keep exactly the rights they had, and no new one is lent. Such an agent [can read your
  calendar](calendar.md#your-agents), with the titles of your Google events.
- A session, through its agent, or through the person it acts for. A session a person starts
  acts for them, a spawned or delegated one for whoever its parent acts for, a dispatched one for
  the Todo's person on that board only. Cron, hook and board-walk sessions act for nobody.
- The operator, when the operator (or an instance owner) made the board private, or no other user
  owns it. Once the operator's account is [confirmed](#one-operator-several-owner-accounts), a board
  another owner account made private is that owner's, and the operator is not on it.
- The Todo Dispatcher the gateway starts for a Todo reads and acts on that one Todo, and nothing
  else on the board.

Nothing on a personal board is given to an agent outside it, by any route; only [its person's own
agents](#a-persons-own-agents) take them. Its Todos carry `personalBoard`, by the board of their
root. The app offers an **Agent** field and **Dispatch** on them for the person's own agents only; Dispatch later, auto-dispatch and
mention are still not offered on them, and a board member's Todo offers none. An agent a Todo had before it moved there can still be taken off it.

## What somebody who is not on it is told

Nothing that names it, instance owners included. `Visibility.canReadBoard`, judged on the account behind the request, decides it on
every route but the two that answer the configuration as it is written, `GET /api/config` (`gateway.todoDepartments`) and
`GET /api/hooks` (a hook's `match`), since an owner reads those to change them:

- `GET /api/departments` leaves it out. `/api/departments/:slug`, its archive routes and everything under `/api/boards/:department`
  answer `404`, as for a department that does not exist.
- `GET /api/org` leaves out its directory. Its department's agents stay in the roster with an empty `department`, there and in
  Statistics. Moving an agent onto a private board or off it is its owner's to decide: `409 private_board` to anybody else.
- A sub-task moved off the board onto an open one keeps its own department, which reads as `null`, and so does the board in the log
  of any Todo that was moved off it (`gateway/hidden-department-names.ts`).
- A refusal says "a private department" where it would name it. The same module does this to every refusal, at the point where a
  reply is sent. It replaces what the caller typed as well, so a slug guessed right is confirmed by the refusal that quotes it.
- The roster in an agent's prompt leaves the department out as the org tools do (`sessions/context/private-departments.ts`).
- `GET /api/people` and `/api/people/invites` leave out roles on it and invites to it, and so does the list of what confirming the
  operator's account closes.

An instance owner who is on the board without owning it reads who is on it and changes nothing: the `/api/boards/:department` routes
that invite, remove or change a role, and those that change or archive the department, answer `403 not_board_owner`. The Dispatcher the gateway starts for a Todo there is told of the
board (`Visibility.mayBeToldOf`), since it has to know whose department the work is.

While no operator's account is confirmed, every owner stands for the operator and is told of the operator's boards. A new board whose
name is taken still gets a numbered slug, which says that something goes by that name, and a Todo
moved off the board keeps its id, whose prefix was made from the board's name.

## A person's own agents

Only the person makes one: `POST /api/personal-employees` with `{displayName, persona, engine?, model?}` (and `GET` to list
them, `PATCH` and `DELETE` on `/api/personal-employees/:name`). It is refused to anything but the person's own signed-in
browser (or, as for everything the operator does, the gateway's own token), to an agent session, to a board member, and with
`409 operator_account_unset` while several owner accounts still share the operator. The name is made new each time, so it brings
no earlier chat with it, and a file already under that name (even one that cannot be read as an agent) is never written over:
the next name is taken. Removing one takes it off the Todos it holds in backlog or blocked (each with its event; one in review, done or cancelled keeps it as its history), and is refused while it is working on a Todo (`409 employee_working`, naming it), with nothing taken off. An instance with none behaves as it always has. These routes are `/api/personal-employees`, not under `/api/boards`: the board routes are the grants on a board, and a board's slug (the first personal board's is `personal`) is never taken for these.

A personal board's department holds agents that are its person's own. An agent is one only when its file
names that department **and** the gateway's `personal_employees` table has its row, which only the person's own route
writes. A file added by hand, or an agent moved there by the organisation's route, is on no board, reads nothing and starts
nowhere. The organisation's routes change none of them and move nobody into or out of a personal department, and a change
given to a whole team (a fallback) skips them. One whose file changed outside the app is labelled with what it now says.

- **What it reads** is what its person reads, judged on every request: the requester of its session is never asked, so a
  private board its person is not on answers "not found" even when somebody else started the session, and once the account is
  disabled it reads nothing. Its plain lists show its person's personal board and no other private board. Every chat of
  its own is marked with the personal board from its first moment, so only its person reads it, and the gateway records whose
  agent it was: if the agent is removed, or its file is moved out of the department, the chat reads nothing from then on
  rather than reading through whoever started it. An agent whose row names another department or person than its file does
  is a stray too, so a file pointed at somebody else's personal department reads nothing there.
- **What it may do** is what any agent may. It reads as its person and does not decide as them. It is lent to no board, and
  a personal board lends none.
- **What starts it:** its person (Dispatch, a dispatch set for later, a mention, a reply to its comment) and their other
  personal agents, directly, with no Todo Dispatcher between; a board hook on its person's personal board. The board walk,
  auto-dispatch, every sweep, every cron job and every connector never do, and no other person, owner or agent does, whatever
  the route: assigning, delegating, tagging, answering, messaging its chat and a new chat are all refused, or kept and wake
  nobody. A cron job that names one is not saved, and one written by hand is refused when it fires, before it makes anything.
  An agent whose person is not an active owner account is started by no route, judged live from the account's role.
  Dispatch of a Todo it was already woken on (by a mention) makes it that Todo's executor, so a second press is refused.
  A session of an outside agent reaches one only while nobody but its person is behind it (below). Every delivery the gateway makes (a heartbeat, a nudge, a Todo's wake, a child's reply, a decision's answer, a skip-level notice) is judged again when it is carried out, whoever made it: a chat whose agent is no longer its person's own, or whose person is not an active owner account, takes none, and a delivery about a Todo goes only to a chat that may be told of it. What a person says by voice is judged the same way. `personal-department-reach.test.ts` lists every place that makes one and how it is judged.
  A `~` tag is judged again when the comment is delivered, by who wrote it recorded on the comment (what they may read and reach), not by the request that made it: a tag its author may not name wakes nobody and puts nothing on the thread.
  A chat of one is named as a parent only by those who reach it, so an outside session cannot make it the parent of a child
  (the child's reply would be a message into it). A delivery the gateway itself makes into a chat (a child's reply, a mention,
  the compaction turn, a scheduler run's included) is let in when the gateway's token comes with a delivery the ledger shows as
  claimed, holding its lease and addressed to that very chat, and only for that delivery's own message: the message route refuses
  a request whose body does not name the delivery its header does, and stores the ledger's words, never the request's. The
  token alone is still the operator, who reads only what they may.
- **Its persona** is its person's alone, wherever the gateway would hand it on: the organisation's list and reads, search, the
  knowledge file reader, the roster in every chat's prompt and what an app lists all leave out its persona and the role made
  from it. Its name, display name and engine stay. An agent with a shell on the gateway's machine can still read the file;
  this keeps it from the app's routes and from other agents' prompts, not from the disk.
- **Where its Todos go.** A shared Todo given to one stays on its own board. One made by delegating to it goes on the
  personal board only when whoever asked can read that board.

A calendar run that names one is refused.

### What it may say

A personal agent reads what its person reads and may pass on, in its own words, what it read of *theirs*, as they could: a
message, a delegation, a new Todo, a comment or an edit on a board others read. Its chats carry the personal board's mark from the
write that makes them, which decides who reads them, and that one mark is not handed on, so a colleague it writes to is
marked with nothing, and so is the chat the person opened with a company agent. Anything it read on a private board shared
with others is handed on with what it sends, the personal board's mark beside it. The gateway holds back none of its writes, shared
notes and files, skills, labels, sprints, connectors, hooks, cron and configuration included, as for every other session; the
instructions it is given say what it may pass on. It never moves a Todo of the board, or its parent, off it, by any route, and
handing out work hands out no access: a session it starts for an agent outside the department acts for nobody. A copy of one
of its chats takes every mark.

What it is told: when it starts, whose agent it is, that it passes on only what the other needs to do their part, and never
anything it read from a private board shared with others. What it reads of its own board comes with a notice that says the same,
not the one every other session gets ("do not write it into messages to anyone who is not a member"). A colleague it hands work
to is told nothing of its person's board alone; any other private board's notice is as it always was.

### Who may reach it

To reach one is to start it, message it, assign it a Todo, tag it or answer it. Its person may, in the app or through their
connectors, and so may their other personal agents. So may another agent's session, **if nobody else is behind it**.

Who is behind a session is kept in `session_people`, one row for each person: everybody who started it, dispatched it, woke it
with a comment, answered its question or wrote in it (a message, one sent for later, typing in the terminal view, a spoken
word, a file pushed into it, an edit of a queued message), with everybody behind its parent and behind each session that sent it
something, and a copy has its source's. A row is the account whenever it is known, `@operator` for the gateway's own token and the
messaging connectors, `email:<address>` for a remote connector (the account that has the address now, and `unknown` while none
has it), `unknown` for a browser with no account (or one that could not be read) and `nobody` where the gateway
started it by itself (the board walk, a schedule). Who among them is the operator is worked out when it is asked, so confirming a
choice, or handing it over, rewrites nothing; `unknown` counts as somebody else once a choice is confirmed. With somebody else
behind it, a session reaches no personal agent, and is messaged by none; the refusal says so, and a new chat is free. A board
member behind a session, one whose question they answered included, closes it the same way and leaves what it reaches of the
company's alone. A chat from before this table has no row, and reaches no personal agent: nor does one write turn it into a chat with only that person behind it, since the first people added to a chat that has no row come with `unrecorded` beside them, which counts as `unknown` for reaching a personal agent, and is ignored when judging whether the chat still acts for its person, as a chat with no row always was. Only the write that makes a session starts its list clean.

The gateway starts one more way: a scheduler run, for the calendar's person alone. A calendar's file may name one of its own person's
agents as the one that runs the scheduler (the planner, which turning the calendar on makes), and the run is started for that
person and judged as it starts. It reaches that person's agents and nobody else's, a file naming another person's is refused, and
the board walk and every other start by the gateway still reach none. A run's own session is read by its person alone: not by any
agent, a person's own included.

A child's reply to a request a personal agent made comes back to it either way: the chat of a child that somebody else has
since written in is closed to the agent that started it, which still gets the reply.

A chat of the operator's that another owner writes in no longer acts for the operator on personal things. A way of starting a
session that forgets to write a row fails shut, a way of writing into one that forgets would not, so every one records its author
and `personal-department-reach.test.ts` goes over all of them.

The person on a personal board is always its owner, for every Todo there: a new one, an occurrence of a
repeating Todo, one moved onto the board, a sub-Todo, and every Todo below a root that moves. It is shown
with no picker and no Remove, and a change to it is refused, not ignored (`422
todo_person_fixed_on_personal_board` on the edit route, `409` with the same code on the member route).
Naming the owner again changes nothing, and clearing an agent leaves the owner as the person. A Todo moved
off the board keeps its person, who can then be changed. Upgrading fills it in once for the open Todos
already there; it writes no event and changes no closed Todo.

A remote MCP call acts for the account behind its verified email. An allow-listed email with **no
account acts as the operator**, until the operator's account is [confirmed](#one-operator-several-owner-accounts) and
for nobody after, so `gateway.remoteMcp.allowedEmails` is a trust list: add only people who may read
everything the operator reads. See [Remote MCP](remote-mcp.md).

To add or remove an agent, open the board and press **Agents on this board**, or **Share board**
where the board can also be shared with people. Only the board's owner can. A board member can choose
only agents that have worked on a board they are on.

## One operator, several owner accounts

`@operator` is one person, but an instance can have several owner accounts, who are different people. **Settings → Calendar →
Which account is the operator?** names the account that is you. Until you **confirm** it, every owner account is the operator
and reads everything personal, as it always has: a choice the gateway made for a lone owner, one made before this existed
and one nobody has confirmed close nothing. Once it is confirmed:

| | Another owner account |
|---|---|
| Open boards, the company board, sprints, hooks, cron, costs, engines, settings, people | As before: it is still an owner |
| Chats with agents that carry nothing private | As before: every owner reads them all |
| The operator's personal board, its Todos, its agents' chats | Nothing. They answer as a board that does not exist |
| The operator's calendar page, Google events, scheduler runs, notices and live updates | Nothing |
| Its own calendar, personal board and Google account | Its alone, as a member's are |
| A private board | Only with a role on it. One it made private itself gives it the owner role, and the operator is not on it |
| A chat that has read the operator's private things | Not there for it, on any route: message, one set for later, attachments, the queue, stop, reset, compact, detach, reattach, copy, archive, delete and bulk delete answer as for an id that does not exist, and so does naming it as the parent of something new or with a `~` tag in a comment. Only a scheduler run can still be stopped, and the answer says nothing of what it holds |
| Its remote connector | Acts for it, not for the operator |
| Making a Todo, or moving or repeating one, onto the operator's personal board | Refused, and it names no board. A private board that is not a personal one is filed on as before |

It works both ways: the operator stops seeing what is personal to another owner. A browser paired by a code that has no account,
and a connector whose email has none, stand for the operator only until it is confirmed. After, they keep the company and read
nothing personal until someone signs in on them. The page that confirms lists each of them by name before its button, with how to
keep it (sign in on the browser, connect the connector again with the operator's email), and lists what closes, to whom, which
chats will act for nobody, and which messaging connectors go on acting for the operator, since anyone on one acts as the operator.
Nothing closes before the button.

After confirming, no other owner can take the place by choosing, demoting, disabling, deleting, making a reset link for the
account or accepting an owner invite that was open before. The operator's account may hand over to another owner, or share
everything again, after a list or a sentence saying what that does. A second owner account cannot be invited, promoted, re-enabled
or set up until the first has confirmed, or chosen to share. If the operator's account stops being an active owner all the same,
what is personal stays closed to every owner until someone on the gateway's machine chooses again. That holds while the account is only switched off or demoted: switching it back on, promoting it, making it a sign-in link or deleting it stay with the gateway's own token, so no other owner can take the place through it.

**Getting back in.** On the gateway's machine, with the app open or closed:

```sh
hundredfold operator-account show
hundredfold operator-account set <email>
hundredfold operator-account unset
hundredfold operator-account recover [<email>]
```

`recover` makes the operator's account an active owner again if it was disabled or demoted, and prints a link, good once and for a day,
that sets a new password. The choice and its confirmation stay. With the email of another owner account it makes that one the
operator's, which is the way when the operator's account was deleted. It only does that for an account you name on purpose: it says who is the operator now, what the named account is (a board member's becomes an owner), and what that opens, and asks. Without a terminal it needs `--yes`, and it never does it unasked. Each use is
recorded and shown on the setting beside who chose and when. None of it runs inside an agent's session.

**What stays the company's.** The instance's limits on runs (concurrency, runs a day, the monthly cost, the models allowed) are the company's, not the
operator's own, so every owner account still reads and changes them, and a session acting for one may. What they are measured against
leaves out the operator's own calendar. The operator's calendar settings are the operator's: another owner, and a session acting for them,
neither reads nor writes them.

**What was set for later.** A message or a dispatch set for later acts, when it is due, for the person who set it, by what the request was (an account,
no account, or the gateway's own token) and never by a name a sign-in proxy forwarded with it. One that waits for a chat a person may not read
is not theirs to see, change, send or cancel: it answers as an id that does not exist.

**What it cannot stop.** This keeps things private between people who trust each other. An owner runs the company, and so can reach
round it: on the gateway's machine, in its database or its configuration (who a messaging connector answers to, for one), or by
asking an agent that has a shell to look there. The terminal, custom apps and the logs are not sorted by board.
Somebody who sets out to read another person's things should be a board member, not an owner.

**A chat of the operator's that has read nothing private** is open to every owner, as before, and is not closed by the confirmation.
Another owner who writes in it is recorded behind it, and from then on it no longer acts for the operator on personal things (it
reads and changes none of them), while the other owner loses none of their company powers. Where sign-in is turned off everyone
who reaches the app is the operator, so nothing can be confirmed, and turning it off later leaves what is personal closed.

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

**Giving work to someone on a board you are not on.** Assigning a Todo to an agent moves it to that agent's
board, and delegating does the same, a new task included. If that board is private and you are not on it, the gateway
refuses, because the Todo would leave your sight with no way back for you. The refusal does not name the board.

**Usage and cost totals include private work.** The Statistics page and the cost report show the operator
counts, times and costs by agent, model and day for every session, those on private boards
included. They never name a Todo, a session or a board, or show any text.

**Sessions.** A session linked to a private Todo, or one that has received private content, is
read only by members (and by itself): its transcript, files, queue, waits and the sockets that
stream it, and it is left out of session lists and searches for everyone else.
A scheduler run on a member's calendar is stricter: only that member reads it, whatever boards it
touched. See [Who can open a run](calendar.md#privacy).

Its answers go back to whoever asked, so a session off those boards cannot message it or land a
delegation in it, unless it is the session it reports to (the last one that delegated into it, or the
one that spawned it, which keeps the exception either way) or one of its own children. The same rule,
with the same exceptions, covers pushing a file into it, naming it as the parent of a spawn or
delegation, and tagging it with `~`; to compact, detach, re-attach or "send now" it is a session
that does not exist. A session always pushes files into itself. Stopping is left to the stop route,
which lets an agent stop only what it spawned or delegated to.

**A session that has received private content is marked for the rest of its life.** (A [person's own agent](#a-persons-own-agents) carries its person's personal board's mark from its first moment, and that one mark is not handed on.) The mark
survives unlinking the Todo, follows a copy of the session, and passes on with what the session
sends: a reply to its parent, a message, a spawn, a delegation or a file pushed into another chat. It passes on too with a message an agent sent to Telegram, when a
reply gives its text to another session: the boards are kept with the message as it is sent (`connectors/shared/sent-by.ts`), and the
text is left out when they could not be read or the mark cannot be written (`sessions/connector-sender.ts`). The mark decides who may read the session and what it
handed on, and nothing else:

- the session, its transcript, files, queue and sockets are read by the board's members alone;
- every session it messages, spawns, delegates to or pushes a file into carries the board too, so is read by the same people.
  A session told of a delegation (the delegate's manager, or a parent named to have the delegation card) takes the marks the
  delegator or delegate had when it was told;
- a person who is not on the board cannot message it, and it cannot message a session of a board it is not on,
  except the session it reports to and its own children. Nor is a delegate's manager told in a chat the delegator may not
  message; the Todo records the delegation instead.

The mark is written with what is handed over, in one transaction (`gateway/hand-over.ts`), and before any live frame of it
is sent. If the mark cannot be written, nothing is handed over; a request that is refused, or that hands nothing over,
leaves no mark. A route that stores a session's words for another goes through `handOver`; what the gateway delivers by
itself (a child's reply, a notice) is marked in the write that claims the delivery.

A sub-task is on its root's board, whatever department it names, so a child under its parent goes under the parent's
board's mark, and under an open parent it is open too. A child moved to another private board before its parent is told
that it settled is left out of what the parent is told.

A status move's note and the reason of a block are a session's words like any other. A chat a board hook starts on the
move, and a parent's owner told that a child settled, take the marks of the session that wrote them. A move keeps the
session its note is from.

**A board member's chat with their own agent** is read by the same rule. It is theirs only while they are on every private
board it carries, by its marks and by the Todo it is linked to. While they are off one (taken off it, or the board made
private again without them), it is in none of their lists or Todo pages, it answers as a chat that does not exist when they
open it, write in it, stop it or archive it, it sends them no live update, and their other agents cannot read it, write in it,
stop it or see it listed. No further turn starts in it either, since its member could not read, stop or account for one: a
queued message, a child's reply and every other delivery of the gateway's own is refused, and a start on its Todo begins a new
chat. The whole chat closes, not only what came from the board, since the gateway does not know which words those were. Put
back on the board, in any role, they have it again as it was. Their open pages are told to read again when a grant of theirs
changes, and when a board one of their chats carries is made private or open.

What their agent's tools read marks the chat, as any session's reads do. A member's agent lists the Todos of every board its
person is on, private ones included, so a plain list marks the chat with each private board it returns a Todo of. Removing the
agent still ends a closed chat, a turn that was running when it closed goes on to its end, and owners see and stop it as any of
the member's chats (never its words).

A chat only linked to a private Todo has no mark, and follows the Todo to its next board. The exception is a board that has projects,
archived ones included: the chats of a Todo that leaves it, and those of its sub-Todos, are marked as it goes
(`work-items/project-marks.ts`), because their briefs may have given a project's name and description. It does not matter whether
the Todo was in one, since its history does not name every project it was read in.

**The gateway holds back one kind of write: memory.** A marked session saves to no [memory store](#memory-stores) but a private
one. Until December 2026 it refused a marked session shared notes, a Todo's
title, notes, person or priority, comments and new Todos on boards others read, messages to people off the board, reasons on
a calendar, free text in a calendar's settings, and everything else not listed as allowed, and kept its calendar titles,
notes and reasons as private words. All of that is gone: after reading anything, an agent writes as it could before reading,
and what it writes is read as written by whoever reads that place. Agents are still told to keep what they read private
(the notice that opens a result carrying a private board's content), and that is an instruction, not a check.
Private words made before then are still kept apart and are shown only to people who can read every board they came from
([private words](calendar.md#private-words)).

**Files in a chat** are read by whoever may read the chat (`calendar/privacy/file-access.ts`, the one place that decides
it, by asking who may read the session). To anybody else a file is one that does not exist: it is left out of the list, and
reading, describing, deleting or probing it by its id or its path, from another chat's file links and the knowledge reader too,
answers as for a file that was never there. That holds for a person and for a calling chat alike. Nor can they hand it on: attached to a message, a new chat, a delegation or a Todo it is an unknown file.

- A file is in the chat whose upload folder holds it (uploaded there, pushed there, or a picture a tool call returned), and in
  every chat it was given to since: on a message, a spawn or a delegation, or with a copy of the chat. The second kind is the
  `file_chats` table, written by a trigger on `messages`, so that no path that stores a message can forget it.
- A file a session stores through `/api/files` is one of that session's own chat too, where that chat is closed to anybody:
  it holds a private board, or is a scheduler run's or a member's. Naming another chat to store it in marks that chat as a
  pushed file would, so the session must be able to push into it; a folder that names no chat is refused, and so is a custom
  path for a second copy. Both are written before the file is (`gateway/stored-file-marks.ts`).
- A file in several chats is open to whoever may read any one of them, and any of those owners may delete it.
- A file in no chat is every owner's, as before. That is one a person uploaded and has not yet sent, one stored without a chat
  by a person or by a session whose chat is open to everybody, and one from before the table that no message shows and no
  chat's folder holds: nothing says whose it is, and closing it would take it from everybody. What counts as
  stored by a session is said below, under calls from a session's shell.
- Deleting a chat opens none of its files: its marks and its rows in `file_chats` stay.
- An agent's list of files leaves out those of private chats, as its list of chats does. A session that reads one by name, or
  gives one to another chat, is marked with the board, unless the file is also in an open chat: one that carries nothing private and is
  no scheduler run's or member's own.
- A session that gives such a file away marks the chat it gives it to as a message would, at that moment, so the file stays with
  the board's members. A person's own agent hands on no mark of its person's board, and a person who attaches their own file to
  an open chat hands on none either: the file is then open to whoever reads that chat, which is what they asked for.
- Upgrading fills the table once from the messages already there. An older gateway opens the database and ignores the table,
  and the trigger goes on recording under it. What only the newer code records (an agent's send, a copy's tool pictures) is missing
  for that time, which can keep such a file from the readers of the second chat and opens nothing.

**Calls from a session's shell.** A session's instructions have every call it makes send the gateway's token with its
caller-session header and capability, as its tools do, and every rule here then judges it as that session. A call with the token
and `X-Hundredfold-Session-Id` only is the operator's in what it reads and may do, since nothing proves the name
(`gateway/named-session.ts`). The name still closes. The session takes the marks of what the call is given, and of what a refused
order on a calendar names. A chat takes the session's marks when the call stores or pushes a file into it, messages it now or for
later, rewrites a message waiting in it, answers its question, gives it a title, delegates to it, or starts it, by a dispatch now
or one set for later. A comment made by such a call keeps the session's name beside it, and a chat the comment wakes or reaches
takes the marks too: by a `@` mention, a `~` tag, a reply, the note a move into review carries, or a board hook on comments.
Everybody behind the session is then behind a chat it writes a message, a file or an answer in. Two things keep the operator alone
behind them, as the call is the operator's: a dispatch set for later, and whoever a new chat acts for. A comment made this way has
nobody known behind it: a chat that its mention, tag, reply or note wakes or reaches records an unknown person, and nobody from
the named session. An answer to a Todo's question keeps the session's name too, so where the asker is gone, the chat the Todo's
owner is told it in takes the marks of that session and of the asker. A call with the token alone is the operator's.

**Work scheduled for later** is judged as a person's press would be when it is scheduled or changed and again when
its time comes: a dispatch armed on a board that is private to someone else, or for someone off the board, starts nothing,
and the Todo's activity says why. A dispatch armed by a held session (a scheduler run or a member's chat) that can no longer write to the Todo's board starts nothing either; one armed by an ordinary session that has read something private starts as scheduled.
A message waiting in a session is shown only to people who may read the session that wrote it, and
nobody can schedule one to a member's scheduler run.

**A question an agent asks belongs to what it is asked on.** One on a private board's Todo, with its
options and its answer, is read and answered by the board's members alone, in the app or on a voice
call; to anyone else it does not exist. A session may not
ask in its own chat if neither the operator nor any other instance owner can open that chat, since nobody else answers there. An
agent that has left the board by the time of the answer is not told it: the answer goes to the
Todo's owner, if the board is open to them.

**A terminal or a voice call closes when its session closes to you.** That happens when the session
is given a private board's content while you have it open, or when you lose the board: you are taken
off it, it is made private, or your account is disabled. You are told that you no longer have access.
Nothing more is shown, read out or sent, and nothing you type or say reaches the session.

**Stopping a session** you may not read says whether it was running and how many background tasks
it had, and nothing of what they were. The Engines page does not name a stopped session you may not
read: it says there are some, and trying the login again restarts them with the rest.

**The remote MCP connector is one session for each person, used by all their conversations**, so a mark for life
would hand a board to everything it ever messages. It hands its marks on to what it messages or delegates to only for 60
minutes after it last read a private board's content, each new read restarting that hour. A message it sets to go out later marks
its target as it is written, since it may be sent after that hour. Who may read what it received
does not change, and none of its writes is held back at any time.

**Live updates.** A calendar's change events reach only the person whose calendar it is, and name
no Todo. Someone put on a board, given another role on it or taken off it is told at once, on their own
sockets and nobody else's, to read their boards and Todos again. The operator is told the same when a change to who owns a
member's private board, or to an account, puts them on it or takes them off it. So is every owner who gains or loses a
private board, or the ownership of one, when the operator's account is confirmed, handed over or unset in the app. That
message does not say which board. The `hundredfold operator-account` command works on the database without the gateway, so
an app that is open shows what it changed once it is reloaded; what each owner may read changes at once either way.

Turning a board private or open again takes effect on the next request. While no board is private,
none of the above does anything.

## What the gateway cannot enforce

These are bound by the session's instructions only:

- **How much a personal agent tells others.** Nothing can tell whether a sentence to a colleague holds something its person would
  rather keep. What it has said cannot be called back, and the colleague's chat is read by whoever reads that colleague's chats, every
  other owner included. And what another owner wrote earlier in a cron job, a hook, a Todo or a shared note can still ask it once
  somebody else starts that: its author is not behind the session, so it may ask, and only the agent's instructions stop it
  from answering. Closing that would close every cron job and hook to it.
- **What a remote connector's client remembers.** Once the hour has passed, a conversation that read
  private content may still hold it, and the gateway no longer refuses its writes.
- **An engine's own memory.** What a session remembers in Claude's, Codex's or another engine's
  local store is outside the gateway.
- **Files on the host.** A session with a shell can write what it read to any file it can reach,
  and can read another session's files there, including engine transcripts.
- **The network.** A session with a shell or a browser can send what it read anywhere.
- **Custom apps, shared notes and the gateway log.** They are not sorted by board. An app keeps what it is given, and
  log lines can name Todos and files.
- **A file before it is sent.** One uploaded and not yet sent is in no chat, so every owner can read it until it is.
- **Files on another machine.** An agent that runs on another host keeps its files there, and a chat's file links read that
  host as they always did. Only the gateway's own store is judged by chat.
- **What a browser has already opened.** It may keep its own copy of a file after the chat closes to its reader.
- **Anything already synced out.** A work block [synced to an external
  calendar](calendar.md#what-is-read-and-written) carries its Todo's title there, and whoever that
  calendar is shared with reads it.

**The instance owner can read the database.** Privacy here is between users of the app, not against
the person running the host.

## Memory stores

With [memory](../memory.md) on, each board has a store, and a private board's store is private. There is no second membership or
mark for it:

- **Who reads it** is whoever `Visibility.canReadBoard` answers for, asked on each request (`memory/access.ts`, `memory/scope.ts`).
  A scoped session is held to its own department's besides.
- **A recall that names it** marks the session with the board, by the mark described above, before anything is answered. So does
  nothing else in memory: a write marks nothing.
- **The mark restricts and never grants.** A marked session writes to the private store it is marked with and nowhere else (new
  entries, edits and archiving). One marked by a reply that is no member writes by deposit, reads nothing of the store and is
  never told its name. Its other writes are as before.
- **A deposit** is any write into a private store by a session that is not both marked with it and a member: it answers an id and
  nothing about the store, and marks nothing.
- **What a session is told** (`memory/instructions.ts`) names only stores it may read, a personal store by its owner. A session
  that is marked while it runs is told on its next turn (`memory/told.ts`), in the prompt each engine gets, a usage-limit retry and
  a fallback link included. A person's own agent is told of its own board's mark by its instructions alone. A running chat is
  not told when it gains or loses another private store it may name. A new chat's section lists them, and asking for one it may
  no longer read is refused as if it did not exist.

A board that is opened again takes its store with it: the mark stops counting and the entries are a department's.

The mem0 server holds private entries beside the others, each store under its own namespace, behind one key that only the gateway
has.
