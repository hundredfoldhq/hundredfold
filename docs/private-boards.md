# Private boards

A board can be private. Every user also has a personal board, which is always private and theirs
alone. This page says what the gateway enforces about a private board, and what it cannot.

## Who is on a private board

- A user with a role on it. On a personal board, its owner and nobody else.
- An employee of its department, or one its owner added. A personal board's department is its
  person's own [employees](#a-persons-own-employees); employees lent to it before that stay on it
  and keep exactly the rights they had, and no new one is lent. Such an employee [can read your
  calendar](calendar.md#your-employees), with the titles of your Google events.
- A session, through its employee, or through the person it acts for. A session a person starts
  acts for them, a spawned or delegated one for whoever its parent acts for, a dispatched one for
  the Todo's person on that board only. Cron, hook and board-walk sessions act for nobody.
- The operator, when the operator (or an instance owner) made the board private, or no other user
  owns it. Once the operator's account is [confirmed](#one-operator-several-owner-accounts), a board
  another owner account made private is that owner's, and the operator is not on it.
- The Todo Dispatcher the gateway starts for a Todo reads and acts on that one Todo, and nothing
  else on the board.

Nothing on a personal board is given to an employee outside it, by any route; only [its person's own
employees](#a-persons-own-employees) take them. Its Todos carry `personalBoard`, by the board of their
root. The app offers an **Agent** field and **Dispatch** on them for the person's own employees only; Dispatch later, auto-start and
mention are still not offered on them, and a board member's Todo offers none. An agent a Todo had before it moved there can still be taken off it.

## A person's own employees

Only the person makes one: `POST /api/boards/personal/employees` with `{displayName, persona, engine?, model?}` (and `GET` to list
them, `PATCH` and `DELETE` on `/api/boards/personal/employees/:name`). It is refused to anything but the person's own signed-in
browser (or, as for everything the operator does, the gateway's own token), to an agent session, to a board member, and with
`409 operator_account_unset` while several owner accounts still share the operator. The name is made new each time, so it brings
no earlier chat with it, and a file already under that name (even one that cannot be read as an employee) is never written over:
the next name is taken. `personal` is the name of everyone's own board, so no board a person makes is given that slug (`400
reserved_board_name`); a department that already has it (one made before this) keeps it, and then its employee grants
(`/api/boards/personal/employees/:employee`) are answered as the person's own employees' route. That is every person's first personal board, whose
slug is `personal`, so the own-employee list also returns `lent`, the names lent to the board before, and `DELETE /api/boards/personal/employees/:name` takes
a lent one off the board (`{deleted, lent: true}`); the app's Added before reads and removes them there. An instance with none behaves as it always has.

A personal board's department holds employees that are its person's own. An employee is one only when its file
names that department **and** the gateway's `personal_employees` table has its row, which only the person's own route
writes. A file added by hand, or an employee moved there by the organisation's route, is on no board, reads nothing and starts
nowhere. The organisation's routes change none of them and move nobody into or out of a personal department, and a change
given to a whole team (a fallback) skips them. One whose file changed outside the app is labelled with what it now says.

- **What it reads** is what its person reads, judged on every request: the requester of its session is never asked, so a
  private board its person is not on answers "not found" even when somebody else started the session, and once the account is
  disabled it reads nothing. Its plain lists show its person's personal board and no other private board. Every chat of
  its own is marked with the personal board from its first moment, so only its person reads it, and the gateway records whose
  employee it was: if the employee is removed, or its file is moved out of the department, the chat reads nothing from then on
  rather than reading through whoever started it. An employee whose row names another department or person than its file does
  is a stray too, so a file pointed at somebody else's personal department reads nothing there.
- **What it may do** is what any employee may. It reads as its person and does not decide as them. It is lent to no board, and
  a personal board lends none.
- **What starts it:** its person (Dispatch, a dispatch set for later, a mention, a reply to its comment) and their other
  personal employees, directly, with no Todo Dispatcher between; a board hook on its person's personal board. The board walk,
  auto-start, every sweep, every cron job and every connector never do, and no other person, owner or employee does, whatever
  the route: assigning, delegating, tagging, answering, messaging its chat and a new chat are all refused, or kept and wake
  nobody. A cron job that names one is not saved, and one written by hand is refused when it fires, before it makes anything.
  An employee whose person is not an active owner account is started by no route, judged live from the account's role.
  Dispatch of a Todo it was already woken on (by a mention) makes it that Todo's executor, so a second press is refused.
  A session of an outside employee reaches one only while nobody but its person is behind it (below). Every delivery the gateway makes (a heartbeat, a nudge, a Todo's wake, a child's reply, a decision's answer, a skip-level notice) is judged again when it is carried out, whoever made it: a chat whose employee is no longer its person's own, or whose person is not an active owner account, takes none, and a delivery about a Todo goes only to a chat that may be told of it. What a person says by voice is judged the same way. `personal-department-reach.test.ts` lists every place that makes one and how it is judged.
  A `~` tag is judged again when the comment is delivered, by who wrote it recorded on the comment (what they may read and reach), not by the request that made it: a tag its author may not name wakes nobody and puts nothing on the thread.
  A chat of one is named as a parent only by those who reach it, so an outside session cannot make it the parent of a child
  (the child's reply would be a message into it). A delivery the gateway itself makes into a chat (a child's reply, a mention,
  the compaction turn, a scheduler run's included) is let in when the gateway's token comes with a delivery the ledger shows as
  claimed, holding its lease and addressed to that very chat, and only for that delivery's own message: the message route refuses
  a request whose body does not name the delivery its header does, and stores the ledger's words, never the request's. The
  token alone is still the operator, who reads only what they may.
- **Its persona** is its person's alone, wherever the gateway would hand it on: the organisation's list and reads, search, the
  knowledge file reader, the roster in every chat's prompt and what a plugin lists all leave out its persona and the role made
  from it. Its name, display name and engine stay. An employee with a shell on the gateway's machine can still read the file;
  this keeps it from the app's routes and from other employees' prompts, not from the disk.
- **Where its Todos go.** A shared Todo given to one stays on its own board. One made by delegating to it goes on the
  personal board only when whoever asked can read that board.

A calendar run that names one is refused.

### What it may say

A personal employee reads what its person reads and may pass on, in its own words, what it read of *theirs*, as they could: a
message, a delegation, a new Todo, a comment or an edit on a board others read. Its chats carry the personal board's mark from the
write that makes them, which decides who reads them, but that one mark holds back none of these and is not handed on, so a
colleague it writes to goes on working freely and is marked with nothing, and so is the chat the person opened with a company
employee. Anything it read on a private board shared with others holds it exactly as before, the personal board's mark beside it.
What stays shut is every standing place and every file it would hand over, and a repeating Todo on a board others read (it goes on
publishing with nobody looking): an attachment on a Todo is not its own words, so it holds
the mark as any other session's does; and shared notes and files, skills, labels, sprints, connectors, hooks, cron and
configuration. It never moves a Todo of the board, or its parent, off it, by any route, and handing out work hands out no access: a
session it starts for an employee outside the department acts for nobody. A copy of one of its chats takes every mark.

What it is told: when it starts, whose employee it is, that it passes on only what the other needs to do their part, and never
anything it read from a private board shared with others. What it reads of its own board comes with a notice that says the same,
not the one every other session gets ("do not write it into messages to anyone who is not a member"). A colleague it hands work
to is told nothing of its person's board alone; any other private board's notice is as it always was.

### Who may reach it

To reach one is to start it, message it, assign it a Todo, tag it or answer it. Its person may, in the app or through their
connectors, and so may their other personal employees. So may another employee's session, **if nobody else is behind it**.

Who is behind a session is kept in `session_people`, one row for each person: everybody who started it, dispatched it, woke it
with a comment, answered its question or wrote in it (a message, one sent for later, typing in the terminal view, a spoken
word, a file pushed into it, an edit of a queued message), with everybody behind its parent and behind each session that sent it
something, and a copy has its source's. A row is the account whenever it is known, `@operator` for the gateway's own token and the
messaging connectors, `email:<address>` for a remote connector (the account that has the address now, and `unknown` while none
has it), `unknown` for a browser with no account (or one that could not be read) and `nobody` where the gateway
started it by itself (the board walk, a schedule). Who among them is the operator is worked out when it is asked, so confirming a
choice, or handing it over, rewrites nothing; `unknown` counts as somebody else once a choice is confirmed. With somebody else
behind it, a session reaches no personal employee, and is messaged by none; the refusal says so, and a new chat is free. A board
member behind a session, one whose question they answered included, closes it the same way and leaves what it reaches of the
company's alone. A chat from before this table has no row, and reaches no personal employee: nor does one write turn it into a chat with only that person behind it, since the first people added to a chat that has no row come with `unrecorded` beside them, which counts as `unknown` for reaching a personal employee, and is ignored when judging whether the chat still acts for its person, as a chat with no row always was. Only the write that makes a session starts its list clean.

The gateway starts one more way: a scheduler run, for the calendar's person alone. A calendar's file may name one of its own person's
employees as the one that runs the scheduler (the planner, which turning the calendar on makes), and the run is started for that
person and judged as it starts. It reaches that person's employees and nobody else's, a file naming another person's is refused, and
the board walk and every other start by the gateway still reach none. A run's own session is read by its person alone: not by any
employee, a person's own included.

A child's reply to a request a personal employee made comes back to it either way: the chat of a child that somebody else has
since written in is closed to the employee that started it, which still gets the reply.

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

To add or remove an employee, open the board and press **Employees on this board**, or **Share board**
where the board can also be shared with people. Only the board's owner can. A board member can choose
only employees that have worked on a board they are on.

## One operator, several owner accounts

`@operator` is one person, but an instance can have several owner accounts, who are different people. **Settings → Calendar →
Which account is the operator?** names the account that is you. Until you **confirm** it, every owner account is the operator
and reads everything personal, as it always has: a choice the gateway made for a lone owner, one made before this existed
and one nobody has confirmed close nothing. Once it is confirmed:

| | Another owner account |
|---|---|
| Open boards, the company board, sprints, hooks, cron, costs, engines, settings, people | As before: it is still an owner |
| Chats with employees that carry nothing private | As before: every owner reads them all |
| The operator's personal board, its Todos, its employees' chats | Nothing. They answer as a board that does not exist |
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
asking an employee that has a shell to look there. The terminal, the files the app serves and the logs are not sorted by board.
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

**A session that has received private content is marked for the rest of its life.** (A [person's own employee](#a-persons-own-employees) carries its person's personal board's mark from its first moment, and that one mark holds back none of what it says in its own words and is not handed on.) The mark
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

- **How much a personal employee tells others.** Nothing can tell whether a sentence to a colleague holds something its person would
  rather keep. What it has said cannot be called back, and the colleague's chat is read by whoever reads that colleague's chats, every
  other owner included. And what another owner wrote earlier in a cron job, a hook, a Todo or a shared note can still ask it once
  somebody else starts that: its author is not behind the session, so it may ask, and only the employee's instructions stop it
  from answering. Closing that would close every cron job and hook to it.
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
