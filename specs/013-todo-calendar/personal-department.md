# One operator, personal departments and recurring work

**Status**: proposed 2026-12-16. Nothing here is built until the operator agrees the shape. The requirements are
FR-080 to FR-094 in [spec.md](spec.md), the calls C78 to C90 in [plan.md](plan.md), the build order in
[tasks.md](tasks.md), and what it changes elsewhere in [changes-to-other-specs.md](changes-to-other-specs.md).

What the operator decided (2026-12-15), which this does not reopen: one calendar for each person, with no overlay;
several employees of their own, in a personal department; they see what the person sees and no more; they talk freely
with other employees, both ways; the scheduler is one of them.

`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`. Lines read at `f15626a02`.

## What already exists

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/calendar/privacy/readable.ts:49`, `:61` | `isInstanceOwner`, and `personSlots`: **every** active owner account holds `@operator` beside its own slot | The one place that makes a second owner the operator. Changed by C78. Checked by running it: with two owner accounts, both read the board with `personal_owner = '@operator'` |
| `G/calendar/privacy/readable.ts:71` | `operatorIsMember`: the operator is on a private board any owner account made private | Amended by C78 |
| `G/calendar/privacy/requesters.ts:57` | A remote connector of any active owner account acts for `@operator` | Amended by C78, or a second owner's connector would still read everything |
| `G/accounts/request-account.ts:16` | `requestAccountId`: a paired browser, the bearer token and an unreadable accounts table all give no account, and no account reads as `@operator` | Split by C79: the gateway's own token stays the operator, and a browser with no account stops being one. Otherwise any browser another owner once paired would still read everything |
| `G/accounts/routes-people.ts:85`, `:97`, `:113` | Any owner may demote, disable or delete any account, and is handed the link that resets its password | Refused for the operator's account, or another owner could take its place (C79) |
| `G/gateway/api.ts:1752` | A pairing code is made only on the gateway's own machine | Used as it is: an owner elsewhere can't pair a browser to get round C79 |
| `G/calendar/caller.ts:25` | `ownerForPerson`: a signed-in owner who names no calendar means `@operator`'s | The default becomes their own for another owner (C78) |
| `G/calendar/series-access.ts:21`, `G/calendar/google/boards.ts:20`, `G/calendar/privacy/boards.ts:100`, `G/gateway/private-session-gate.ts:50` | Powers over the company (write on every board they read, make a department private, stop a run) asked as "holds the `@operator` slot" | Have to ask for the owner role instead, or a second owner would lose them |
| `G/board-hooks/actor.ts:46`, `:94`, `G/calendar/hooks/actor.ts:32`; `G/calendar/privacy/boards.ts:80`, `G/calendar/hooks/payload.ts:105`, `G/calendar/causes.ts:85` | `boardMemberIdOf` answers two questions: **who acted** (the first three) and **whose calendar it is** (the last three) | Split. Acting stays by role, or a second owner's work on a company board would stop setting off hooks. Whose calendar follows C78, so a hook is told of theirs as of a member's |
| `G/calendar/privacy/readable.ts:88` | `employeeIsMember`: an employee of a private board's department is on it, **except** on a personal board | The exception goes (C81). Run today, an employee whose department is a personal board is not a member of it |
| `G/calendar/privacy/readable.ts:94` | `sessionIsMember`: a session reads through its employee **or** the person it acts for | For a personal employee only its own person counts (C82) |
| `G/calendar/privacy/readable.ts:200` | `hiddenBoards`: a session's lists leave out private boards it did not name | Kept. It is what stops a list from marking a session by accident |
| `G/gateway/private-boards.ts:78` | `personalBoard`: every personal board is already a department with a slug and a prefix | The personal department is this, not a new thing |
| `G/work-items/department-scope.ts:93`, `:126` | `mayHoldTodo` and `cronTargetRefusal` | **Rejected**: `scoped` and `dedicated` confine employees to their department and close the calendar to them, the opposite of what is wanted. A personal department stays `open` in this sense |
| `G/work-items/assignment.ts:90` | `departmentAfterAssignment`: with open departments a Todo follows its assignee's department | Run today, assigning a shared Todo to an employee of a personal board **moves it onto that board**, out of everybody else's sight. C83 stops it |
| `G/gateway/api.ts:4110` | A delegation with no Todo makes one in the delegate's department | The same trap for a new Todo (C83) |
| `G/calendar/privacy/dispatch-refusal.ts:29` | `dispatchRefusal`: the one rule every start asks, which refuses all of a personal board | Amended by C83. Every route already asks here |
| `G/board-walk/board.ts:94` | The board walk never starts a personal-board Todo, nor is shown one | Kept: its prompt and transcript are the company's |
| `G/calendar/privacy/marks.ts:74` | `inheritMarks`: whatever a marked session sends marks who receives it | Amended by C84 |
| `G/calendar/privacy/mark-readers.ts:43`, `G/gateway/private-mark-rules.ts:301`, `:328` | Where a marked session may write, and the rule for each kind of route | Amended by C84 for the first table; the second is untouched |
| `G/gateway/private-session-gate.ts:41` | `mayMessageSession`: a session off the boards a marked one carries may not message it | Amended by C85 |
| `G/calendar/privacy/run-sessions.ts:35` | `opensRunsOf`: a run on `@operator`'s calendar is open to every employee's session | Amended by C86 |
| `G/calendar/runs/gates.ts:47`, `G/calendar/runs/confine.ts:34` | A run may already name an employee, if the operator allows it, and is confined to two tools whoever it runs as | Used as it is, with one exception to the allow-list (C86) |
| `G/accounts/member-chat-access.ts:14` | No board member may message any session | Why members get no personal employees yet (C88) |
| `G/gateway/org-api.ts:208` | Employees can be edited over the API, and not made | C88 adds making and removing, for personal employees only |
| `G/gateway/budgets.ts:18`, `G/calendar/runs/store.ts:143` | A monthly cap for each employee; what a calendar's runs cost since a date | Both used by C87 |
| `G/calendar/series.ts:258`, `:283` | An occurrence may carry an assignee, and is marked never to start by itself | C89 adds the start |
| `G/work-items/dispatch-schedule.ts:76` | `armDispatchSchedule`: a Todo started when its start date comes | Used by C89. No second timer |
| `G/cron/runner.ts:116`, `G/work-items/store.ts:79` | **Every cron job with a prompt already makes a Todo on the company board each time it runs**, closed by itself when the run succeeds. Only built-in action jobs make none | So "a cron job may make a Todo" needs no work. What is missing is a way to make none (C90) |

## 1. One operator (C78, C79)

`@operator` is one person. The setting that names the operator's account decides it. Once an account is chosen and
confirmed, other owner accounts keep every power over the company and lose sight of what is personal to the operator. It
works both ways: the operator loses sight of what is personal to them.

| What | Another owner account, once the operator's is confirmed |
|---|---|
| Open boards, the company board, sprints, hooks, cron, costs, engines, settings, people | As now |
| Chats with employees that carry nothing private | As now: every owner reads them all |
| The operator's personal board, its Todos, its employees' chats | Nothing. It answers as a board that does not exist |
| The operator's calendar page, Google events, scheduler runs, notices and live updates | Nothing |
| Their own calendar, personal board, Google account, personal department | Theirs alone, as a member's are |
| A private board | Only with a role on it, as for a member. One they made private themselves gives them the owner role, in the same step for those made before |
| A chat of theirs that had read the operator's private things | Closes to them, and an open one is cut off at once, as when anyone loses a board |
| Their remote connector | Acts for them, not for `@operator` |
| A browser with no account (paired by code), or a connector whose email has none | The company as now, and nobody's personal things until someone signs in on it |

**What it does not hide.** The operator's calendar is open to every employee, so an employee another owner is chatting
with can still read its times, the titles of shared Todos and those of busy blocks not kept as private words. It can't
read private Todos or Google titles. A chat the operator started that has read nothing private is open to every owner, as
now. Another owner may write in it, and so have it change the operator's things; once it reads one, it closes to them.

**Choosing is a privacy decision.** Before it is saved, the page lists what closes and to whom, the private boards, the
browsers and the connectors with no account included, and asks once. Nothing closes before that. An account the gateway
chose by itself, because it was the only owner, or that somebody chose before this existed, folds the calendars and closes
nothing until it is confirmed. `confirmed_at` on the setting's row is what tells them apart.

| Who may | While nothing is confirmed | Once it is |
|---|---|---|
| Choose and confirm | A signed-in owner, **their own account only**. The gateway's own token, any | The chosen account may hand over to another owner, after a list saying that everything personal goes to them. The gateway's own token |
| Unset it, which shares everything again and says so first | Any signed-in owner, as a decision to share | The chosen account, or the gateway's own token |
| Demote, disable or delete the chosen account, or make its reset link | Any owner, as now | The gateway's own token. The chosen account itself may make its own link, and the rest only after it has handed over or unset |
| Sign the chosen account out of its browsers | Any owner | Any owner: it shows nothing, and helps when a browser is stolen |
| Choose again when the chosen account is no longer an active owner | | The gateway's own token alone. Personal things stay **closed** to everybody else until then |

- "The gateway's own token" means a person on its machine: `hundredfold operator-account` shows, sets and unsets the choice
  and makes the reset link. No agent session may do any of it.
- Confirming ends every open reset link of that account, since another owner may be holding one, and offers to sign out its
  other browsers.
- Every owner sees who is the operator, who chose it and when. So an owner who takes the place first, before the right
  person does, is seen at once. They learn nothing they could not already read, and the machine puts it right.
- A second owner can't be invited, promoted, re-enabled or set up until the only one has confirmed, or has chosen to
  share. Otherwise the newcomer would read everything on the first day.
- An account that can't be looked up reads nothing personal. Today that failure reads as the operator.
- Where sign-in is turned off, everyone who reaches the app is the operator, so nothing can be confirmed. Turning it off
  later leaves personal things closed.

**What it can't stop.** An owner runs the company, and so can reach round this: on the gateway's machine, in its database or
its configuration (who a messaging connector answers to, for one), or by asking an employee that has a shell to look there.
This keeps things private between people who trust each other. It is no defence against an owner who sets out to read them;
somebody like that should be a board member. The documentation and the page that confirms it say so in those words.

Until an account is confirmed on an instance with several owners, everything stays shared as it is today, except that
nobody can add a personal employee: it would belong to two people.

**Where it lands.** `personSlots`, `operatorIsMember` and the connector's requester ask one function, "does this account
stand for the operator". Until the choice is confirmed it answers as today, yes for every owner. The calendar's alias asks
something else, which account is chosen, so it works without a confirmation. Checks about running the company ask for the
owner role, and the four in the table above that read the slot today are changed to. Every use of either is listed in the
pull request and tested from both sides, because one left on the wrong side either leaks or takes a power away.

## 2. The operator's other calendar (C80)

The operator's account has a second calendar under its own name. The release's alias sends its Todos to `@operator`'s and
turns it off if nobody typed anything on it. If somebody did, it stays, and **Bring over** moves what was typed. Only the
chosen account can press it, it never runs by itself, and it shows first what it would do.

The rule for words: `@operator`'s calendar is read by every employee and the other one is not. So **every title, note and
reason that moves becomes a private word**, shown to others as "Busy", until its owner types it again. Times do become
visible, as busy time. The names of working hours can't be hidden, because the planner's reasons show them, so the
preview lists them.

| Table, or file | Rule |
|---|---|
| `calendar_owners` | Not moved. `@operator`'s row keeps its zone and defaults. If that calendar was never turned on, it takes the other's zone and is turned on. The other's row ends off |
| `todo_schedule` | Not touched. The alias already answers `@operator`, and its `schedule_id` works again once the hours have moved |
| `calendar_schedules` | Moved with their ids. One equal in hours and zone to one of the same name there is not: what names it is pointed at that one. Same name, other hours: moved as "<name> (2)" |
| `calendar_day_overrides` | Moved, unless `@operator` has one that day. Then `@operator`'s stays, and the other is listed as left behind |
| `calendar_busy_blocks`, and the side table of their kinds | Moved with their ids |
| `calendar_work_blocks` | Those set by hand and those with work done: moved with their ids. The rest were released when the alias applied. Two pins that now overlap both stay, as a conflict |
| `calendar_deadline_states` | Deleted. The next placement writes them |
| `calendar_series`, `calendar_occurrences` | The series changes owner and keeps its id, so no Todo is made twice. Its words are the board's, not the calendar's, so nothing new is shown |
| `calendar_connections`, `calendar_external_events`, `calendar_google_events`, and the token file | Moved together if `@operator` has no Google account connected. The token file's name comes from the owner: the new one is written first, then the rows change in one transaction, then the old file goes, so a crash leaves a spare file and never a lost connection. If both are connected, `@operator`'s stays and the other is disconnected in the usual way. Titles still show only to the owner and those on their personal board |
| `calendar_private_words` | Follows what it is about |
| **`calendar_runs`** | **Never moved.** Its owner decides who reads the transcript (call C38). Past runs stay readable by the person, through their own slot |
| `calendar_changes` | Not moved: it holds words. Undoing one of them is refused afterwards, with the reason |
| `calendar_notices`, `calendar_hook_runs` | Not moved: logs |
| `calendar_causes` | `repair` and `owed` rows are deleted, `series:` rows follow their series, `run:` rows stay |
| `calendar/user-<id>.md` | If `calendar/operator.md` is still as shipped, the other's text replaces it. Otherwise the operator's stays and the page shows the other beside it, to copy from. The old file is kept |
| A personal board under the account's own name, from when it was a member | Not a calendar, and not moved. It stays a personal board of the same person |

One row in `calendar_changes` (`config`) lists the ids that moved, with no words, so it can be put back by hand. The app
offers no undo: a second move back would need every rule here in reverse, for something done once.

## 3. The personal department (C81 to C85)

It is the personal board, which is already a department, now with employees of its own.

**Who is in it.** An employee whose department is a person's personal board is that person's **personal employee**. It lives
there and nowhere else; it is not a company employee on loan. Nothing new is stored: the roster gives the department and
`board_privacy.personal_owner` gives the person. Other people and employees see its name, so they can write to it, and not
its persona, which can say private things.

**What it reads: what the person reads, and never more.** The person is the only one who counts, whoever started the chat.
That covers open boards, their personal board, their calendar with its Google titles, and the private boards they are on.
A private board they are not on does not exist for it. It is judged live, so when the person loses a board so does it, and
an employee that leaves the department, or whose person's account is disabled, reads nothing private on the next request.

**What it may do: what any employee may.** It reads as the person, and it does not decide as them. It doesn't close or
approve Todos, change settings, share a board, answer a question meant for the person, or confirm a move off a private
board. It does schedule any Todo on the person's calendar, whichever board that is on.

**What can start it.**

| On a Todo of the personal board | |
|---|---|
| The person: Dispatch, a dispatch set for later, a mention | Starts the employee named, with no Todo Dispatcher between, since the Dispatcher is the company's |
| Another of their personal employees | Yes |
| A repeating Todo that starts an employee (section 5), a board hook whose one action starts one | Yes |
| The board walk and auto-start | Never |
| Any employee who is not in the department | Never, by any route |

On a shared Todo it is assigned and started like anybody. **The Todo stays on its board.** A Todo made by delegating to it
goes on the personal board only when whoever asked can read that board, and otherwise where a Todo for an employee with no
department goes.

### Where the privacy line sits

The rule today: once a session has read something private it is marked for life, whatever it sends marks the receiver, and
it may not write anywhere others read. Applied here it would lock the planner in on its first look at the calendar, and
lock every colleague it spoke to. So for a personal employee the line moves, and only for what is the person's own:

> What your employee reads of **yours** it may pass on in its own words, as you could. What it reads on a private board you
> share **with others** it may not. Nobody can open your things, or its chats, through it.

| A personal employee that has read | Messages, delegations, new Todos, comments, edits on boards others read | Shared notes and files, skills, labels, sprints, connectors, hooks, cron, configuration |
|---|---|---|
| Nothing private but its person's own board and calendar | Allowed | Refused, as now |
| Another private board as well | Refused, as now | Refused, as now |

1. **Every session of a personal employee is marked with the personal board from its first moment**, in the same write that
   makes it. So its chats are readable only by the person and the department, whoever started them. An outside employee that
   delegated to it gets its replies and can't open its chat.
2. **That one mark does not hold back the writes in the middle column, and does not travel** to a receiver who is not on the
   personal board. To one who is, it does. Every other mark it carries works as today. A copy of a session takes all marks.
3. **Standing places stay shut.** A message goes to one reader for one purpose. A shared note, a skill or a channel is read
   by everyone from then on, and nobody sees it happen.
4. **Words, not the thing itself.** It may tell a colleague about a private Todo. It may not move that Todo, or its parent,
   off the personal board by any route, nor give anyone access to it.
5. **Handing out work hands out no access.** A session it starts for an employee outside the department acts for nobody. It
   can't open the person's things by naming them.
6. **It doesn't lock itself by accident.** Lists and the calendar leave out other private boards' titles: on the calendar
   such a Todo is busy time with its id and the words "private board". Asking for that Todo or board by name opens it, and
   from then on the second row of the table applies to that chat. A new chat is free again.
7. **On the calendar** its words are kept as private words, shown to others as "Busy", as for any session that has read
   something private.
8. **It is told so**: whose employee it is, that it should pass on only what the other needs, and never from a private board
   shared with others.

**Who can reach it.** The person, in the app or through their connectors; other employees' sessions that act for the person
or for nobody; and the gateway itself. **A session that acts for a different person can neither start nor message it, nor be
messaged by it.** Without that, another owner could ask any employee to ask the planner, and read the answer.

**What is bound by instructions only**, and goes in the documentation: how much it says. Nothing can tell whether a sentence
to a colleague holds something the person would rather keep. What it has said can't be called back, and the colleague's chat
is readable by whoever reads that colleague's chats.

**Worked example.** The operator's planner reads "Dentist, Thursday 15:00" (Google) and "Tax return" (personal board).

- It asks the operations employee to move Thursday's review to Friday, "there's a clash at three". Allowed, and the
  colleague goes on working freely.
- It makes a Todo on an open board, "Send last year's invoices to the accountant". Allowed.
- It writes "dentist on Thursday" to the shared notes. Refused.
- Operations asks it what else is on the personal board. Nothing stops it from answering but its instructions.
- Operations opens the planner's chat, or the Todo "Tax return". Neither exists for it. (In a chat the operator starts
  with Operations themself, naming that Todo opens it, as today. That chat is then held to today's rule in full.)
- The planner opens a Todo on "Hiring", a private board shared with two people, then messages operations. Refused in that
  chat.

## 4. The scheduler, who pays, and who may add one (C86 to C88)

**The scheduler is the planner.** Turning a calendar on makes one employee in the personal department, the planner, and
names it in the calendar file. A calendar that is already on is not changed: its settings page offers it with one button,
because an upgrade never writes that file. The run itself stays what it is: two tools, the shipped skill, the person's
rules. What changes is its name, its persona, and that the person can open a chat with the same employee and ask why a block
moved. It answers from the run's record. A person's own employees need no place on the operator's list of allowed employees;
engines and models still do. With `employee: null` a run works as no employee, as now.

**A run is read by its person alone.** Call C38 says so for members' calendars and made an exception for the operator's,
which every employee's session may open. The exception goes, for past runs too, since it is decided from `calendar_runs`. The
run's record (how many blocks moved, and the reasons a reader may have) stays where it is.

**Who pays.** The account behind the employee's engine, as for every employee: that is the operator's unless the employee is
given another. It is counted against the person. The month's cost shown for each person becomes their runs plus their
personal employees' chats, a run counted once, and for the operator the runs under both slots. A monthly limit, where one is
set, stops runs only. An employee can be capped as any other can.

**Who adds and removes them.** The person, on their personal board, under **Your employees**: a name, what it does, its
engine and model. Never a session, so an employee can't make another. Removing one keeps its chats and takes it off its
Todos. At first this is for owner accounts. Board members can't chat with any employee today, so one of theirs could only
ever run the scheduler, which works without. Nothing here is keyed to owners, so members can follow once they can chat.

**What happens to what exists.** The personal board's Todos stay as they are. A company employee that was lent to one
keeps exactly what it has (it reads, it is never started, today's write limits hold), shows as "Added before", and can be
removed. No new one is lent. Lending stays as it is on private boards that are not personal.

## 5. Cron and repeating Todos (C89, C90)

They stay two engines, because they fail differently. A cron job that is missed is missed. A repeating Todo that is missed
stacks up or is skipped, and it sits on a board with a review. They are joined in three places:

| | Today | Proposed |
|---|---|---|
| A repeating Todo that starts an employee | It can name an employee, who is never started | A switch, **Start them on each one**. Each Todo starts them at its set time, or when its day begins, through the dispatch-for-later that exists. It takes none of the person's time: it shows as a line on the day, not a block. A must-do at its stack limit makes no more, so it starts no more |
| A cron job and Todos | Every job with a prompt makes a Todo on the company board each run, closed when the run succeeds | A switch on the job, **Keep a Todo for each run**, on as today. Off suits chores: the run history and the chat remain |
| Seeing everything that recurs | Two places | The Cron page also lists repeating Todos that start an employee, with the next time, each opening its own editor. It lists what the viewer may read |

A cron job can't run as a personal employee. Its prompt is in a file every employee can read and its Todo is on the company
board. The refusal says to use a repeating Todo on the personal board.

## What is hard to undo

| | |
|---|---|
| Words a personal employee has passed on | Can't be taken back |
| What another owner has already seen | The same. Closing it only works from then on |
| Bring over | By hand, from the list of ids |
| Everything else | Remove the employee, unset the account, turn the switch off. No existing table changes shape and no Todo moves |
