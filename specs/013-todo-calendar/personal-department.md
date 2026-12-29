# One operator, personal departments and recurring work

**Status**: sections 1 to 5 agreed by the operator on 2026-12-16, with one change: board members have agents of
their own in the first version too. Section 6 is how, and is proposed. The requirements are
FR-080 to FR-100 in [spec.md](spec.md), the calls C78 to C97 in [plan.md](plan.md), the build order in
[tasks.md](tasks.md), and what it changes elsewhere in [changes-to-other-specs.md](changes-to-other-specs.md).

What the operator decided (2026-12-15), which this does not reopen: one calendar for each person, with no overlay;
several agents of their own, in a personal department; they see what the person sees and no more; they talk freely
with other agents, both ways; the scheduler is one of them.

`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`. Lines read at `f15626a02`.

## What already exists

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/calendar/privacy/readable.ts:49`, `:61` | `isInstanceOwner`, and `personSlots`: **every** active owner account holds `@operator` beside its own slot | The one place that makes a second owner the operator. Changed by C78. Checked by running it: with two owner accounts, both read the board with `personal_owner = '@operator'` |
| `G/calendar/privacy/readable.ts:71` | `operatorIsMember`: the operator is on a private board any owner account made private | Amended by C78 |
| `G/calendar/privacy/requesters.ts:57` | A remote connector of any active owner account acts for `@operator` | Amended by C78, or a second owner's connector would still read everything |
| `G/accounts/request-account.ts:16` | `requestAccountId`: a paired browser, the bearer token and an unreadable accounts table all give no account, and no account reads as `@operator` | Split by C79: the gateway's own token stays the operator, and a browser with no account stops being one. Otherwise any browser another owner once paired would still read everything |
| `G/calendar/notices.ts:115`, `warnings.ts:53`, `recent-changes.ts:70`, `google/wanted.ts:43`, `google/boards.ts:16`, `privacy/readable.ts:98` and `:125`, `privacy/session-calendars.ts:29`, `privacy/decision-access.ts:27`; `G/gateway/todo-board-move.ts:26` | The gateway's own work, where `personSlots` with no account means the operator | Must not close. The split is made where a request is identified (C79) |
| `G/sessions/scheduled-message-fire.ts:61` | A message set for later is sent with the gateway's own token, and who set it is dropped | Sent as whoever set it, or another owner's would arrive as the operator's (C79, C85) |
| `G/gateway/private-session-gate.ts:46` | `mayMessageSession`, and `mayUse` below it: a person may message any chat, and stop, reset, detach, reattach, compact, attach to or delete it or clear its queue, one they can't read included. Harmless while every owner is the operator | A chat a person can't read isn't there for them, on any route (C78) |
| `G/gateway/todo-session-tags.ts:56`, `G/gateway/api.ts:1246`, `G/gateway/terminal-api.ts:52` | A chat can also be named by a `~` tag in a comment, or as the parent of a new chat, delegation or terminal. Each leaves out only closed runs, and the first two deliver words into it | The same rule: one the caller can't read is an id that doesn't exist (C78) |
| `G/gateway/api.ts:2577` | `bulk-delete` takes a list of ids and leaves out only closed scheduler runs, so the check on one session never sees it | Leaves out every chat the caller can't read (C78) |
| `G/accounts/routes-people.ts:85`, `:97`, `:113` | Any owner may demote, disable or delete any account, and is handed the link that resets its password | Refused for the operator's account, or another owner could take its place (C79) |
| `G/gateway/api.ts:1752` | A pairing code is made only on the gateway's own machine | Used as it is: an owner elsewhere can't pair a browser to get round C79 |
| `G/calendar/caller.ts:25` | `ownerForPerson`: a signed-in owner who names no calendar means `@operator`'s | The default becomes their own for another owner (C78) |
| `G/calendar/series-access.ts:21`, `G/calendar/google/boards.ts:20`, `G/calendar/privacy/boards.ts:100`, `G/gateway/private-session-gate.ts:50` | Powers over the company (write on every board they read, make a department private, stop a run) asked as "holds the `@operator` slot" | Have to ask for the owner role instead, or a second owner would lose them |
| `G/board-hooks/actor.ts:46`, `:94`, `G/calendar/hooks/actor.ts:32`; `G/calendar/privacy/boards.ts:80`, `G/calendar/hooks/payload.ts:105`, `G/calendar/causes.ts:85` | `boardMemberIdOf` answers two questions: **who acted** (the first three) and **whose calendar it is** (the last three) | Split. Acting stays by role, or a second owner's work on a company board would stop setting off hooks. Whose calendar follows C78, so a hook is told of theirs as of a member's |
| `G/calendar/privacy/readable.ts:88` | `employeeIsMember`: an agent of a private board's department is on it, **except** on a personal board | The exception goes (C81). Run today, an agent whose department is a personal board is not a member of it |
| `G/calendar/privacy/readable.ts:94` | `sessionIsMember`: a session reads through its agent **or** the person it acts for | For a personal agent only its own person counts (C82) |
| `G/calendar/privacy/readable.ts:200` | `hiddenBoards`: a session's lists leave out **every** private board it did not name, its own included | Amended for a personal agent: its person's personal board is listed, or a plain list would miss the personal Todos. The others stay out, which is what stops a list from marking a session by accident |
| `G/calendar/privacy/requesters.ts:45` | `dispatchRequester`: a dispatched session acts for the Todo's person, or for nobody, **whoever pressed Dispatch** | Not enough to judge C85 on: another owner could dispatch any agent to go and ask. C85 records who is behind a session |
| `G/gateway/todo-comment-routing.ts:68` | `commentAccountOf`: the account behind a comment is known | Used by C85 for tags and answers |
| `G/gateway/org-yaml-files.ts:107` | `WRITABLE_FIELDS`: any owner may change an agent's department and persona, and any agent that can edit `org/` can too | So the file alone can't decide who is in a personal department (C81) |
| `G/work-items/blocker-addressee.ts:52` | A blocked Todo whose person is **any** owner account is brought to `@operator` | Follows C78: to the person it belongs to |
| `G/gateway/private-boards.ts:78` | `personalBoard`: every personal board is already a department with a slug and a prefix | The personal department is this, not a new thing |
| `G/work-items/department-scope.ts:93`, `:126` | `mayHoldTodo` and `cronTargetRefusal` | **Rejected**: `scoped` and `dedicated` confine agents to their department and close the calendar to them, the opposite of what is wanted. A personal department stays `open` in this sense |
| `G/work-items/assignment.ts:90` | `departmentAfterAssignment`: with open departments a Todo follows its assignee's department | Run today, assigning a shared Todo to an agent of a personal board **moves it onto that board**, out of everybody else's sight. C83 stops it |
| `G/gateway/api.ts:4110` | A delegation with no Todo makes one in the delegate's department | The same trap for a new Todo (C83) |
| `G/calendar/privacy/dispatch-refusal.ts:29` | `dispatchRefusal`: the one rule every start asks, which refuses all of a personal board | Amended by C83. Every route already asks here |
| `G/board-walk/board.ts:94` | The board walk never starts a personal-board Todo, nor is shown one | Kept: its prompt and transcript are the company's |
| `G/calendar/privacy/marks.ts:74` | `inheritMarks`: whatever a marked session sends marks who receives it | Amended by C84 |
| `G/calendar/privacy/mark-readers.ts:43`, `G/gateway/private-mark-rules.ts:301`, `:328` | Where a marked session may write, and the rule for each kind of route | Amended by C84 for the first table; the second is untouched |
| `G/gateway/private-session-gate.ts:41` | `mayMessageSession`: a session off the boards a marked one carries may not message it | Amended by C85 |
| `G/calendar/privacy/run-sessions.ts:35` | `opensRunsOf`: a run on `@operator`'s calendar is open to every agent's session | Amended by C86 |
| `G/calendar/runs/gates.ts:47`, `G/calendar/runs/confine.ts:34` | A run may already name an agent, if the operator allows it, and is confined to two tools whoever it runs as | Used as it is, with one exception to the allow-list (C86) |
| `G/accounts/member-chat-access.ts:14` | No board member may message any session | Opened for a member's own agents and nothing else (C95) |
| `G/gateway/org-api.ts:208` | Agents can be edited over the API, and not made | C88 adds making and removing, for personal agents only |
| `G/gateway/budgets.ts:18`, `G/calendar/runs/store.ts:143` | A monthly cap for each agent; what a calendar's runs cost since a date | Both used by C87 |
| `G/calendar/series.ts:258`, `:283` | An occurrence may carry an assignee, and is marked never to start by itself | C89 adds the start |
| `G/work-items/dispatch-schedule.ts:76` | `armDispatchSchedule`: a Todo started when its start date comes | Used by C89. No second timer |
| `G/cron/runner.ts:116`, `G/work-items/store.ts:79` | **Every cron job with a prompt already makes a Todo on the company board each time it runs**, closed by itself when the run succeeds. Only built-in action jobs make none | So "a cron job may make a Todo" needs no work. What is missing is a way to make none (C90) |

## 1. One operator (C78, C79)

`@operator` is one person. The setting that names the operator's account decides it. Once an account is chosen and
confirmed, other owner accounts keep every power over the company, except over a chat they can't see, and lose sight of
what is personal to the operator. It works both ways: the operator loses sight of what is personal to them.

| What | Another owner account, once the operator's is confirmed |
|---|---|
| Open boards, the company board, sprints, hooks, cron, costs, engines, settings, people | As now |
| Chats with agents that carry nothing private | As now: every owner reads them all |
| The operator's personal board, its Todos, its agents' chats | Nothing. It answers as a board that does not exist |
| The operator's calendar page, Google events, scheduler runs, notices and live updates | Nothing |
| Their own calendar, personal board, Google account, personal department | Theirs alone, as a member's are |
| A private board | Only with a role on it, as for a member. One they made private themselves gives them the owner role, in the same step for those made before |
| A chat that has read the operator's private things | Closes to them, and an open one is cut off at once, as when anyone loses a board. **It is not there for them on any route**: message, one set for later, attachments, the queue, stop, reset, compact, detach, reattach, copy, archive, delete and bulk delete answer as for an id that doesn't exist. So does naming it as the parent of something new, or with a `~` tag in a comment. Otherwise they could write blind into it and have it change private Todos, or end its work. This holds for a personal agent's chats and for any other agent's that has read something personal |
| Stopping work they can't see | A scheduler run, as now, with an answer that says nothing of what it holds. Nothing else. The agent's monthly cap, if one is set, refuses its next turn. It doesn't stop one that is running, and today it doesn't count chats begun in an earlier month (`G/gateway/budgets.ts:28`). To stop one at once, they ask the operator |
| Their remote connector | Acts for them, not for `@operator` |
| A browser with no account (paired by code), or a connector whose email has none | The company as now, and nobody's personal things until someone signs in on it |

**What it does not hide.** The operator's calendar is open to every agent, so an agent another owner is chatting
with can still read its times, the titles of shared Todos and those of busy blocks not kept as private words. It can't
read private Todos or Google titles. A chat the operator started that has read nothing private is open to every owner, as
now, and another owner may write in it. From then on it acts for nobody where personal things are concerned, or they could
have it change the operator's (it is the same record as in section 3, "Who can reach it").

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

- "The gateway's own token" means a person on its machine, with `hundredfold operator-account`: `show`, `set <email>`,
  `unset` and `recover` (below). No agent session may do any of it.
- Confirming ends every open reset link of that account, since another owner may be holding one, and offers to sign out its
  other browsers.
- Every owner sees who is the operator, who chose it and when. So an owner who takes the place first, before the right
  person does, is seen at once. They learn nothing they could not already read, and the machine puts it right.
- A second owner can't be invited, promoted, re-enabled or set up until the only one has confirmed, or has chosen to
  share. Otherwise the newcomer would read everything on the first day. Accepting an owner invite checks it too, in the same
  transaction, since one may be open already when this arrives.
- An account that can't be looked up reads nothing personal. Today that failure reads as the operator.
- Where sign-in is turned off, everyone who reaches the app is the operator, so nothing can be confirmed. Turning it off
  later leaves personal things closed.

**Confirming must not shut the operator out.** What has no account stands for `@operator` today and stops doing so, so the
page lists each of these by name before the button, and how to keep it. The button is there only in a browser signed in as
the account being confirmed, so at least that one goes on working.

| What has no account | After confirming | To keep it |
|---|---|---|
| A paired browser (listed by name and when last used) | Loses the personal things, keeps the company. Where one would show, it offers the sign-in form | Sign in on it |
| A remote connector whose email has no account (listed by email) | The same | Connect it again with the chosen account's email. Giving that email an account of its own would make it another person |
| A messaging connector, and a voice call through it | As now: it acts for the operator. The list says who each one answers, since anyone on it acts for the operator | Nothing to do, or take somebody off it |
| A cron job, a board hook, the board walk | As now: each acts for nobody, and has never read the personal board unless its agent was lent to it | Nothing to do |
| A scheduler run, and a session dispatched on a Todo whose person is the operator | As now: the calendar's own, and that Todo's board only | Nothing to do |
| A chat opened from a browser with no account, and work any chat of the operator's had handed out (listed by number) | Acts for nobody. It goes on working for the company and reads nothing more that is personal, since nobody can say which owner opened it | Open a new chat once signed in |
| A dispatch set for later from such a browser | Starts on a shared board as set. On the personal board it is refused, with a notice. The same where the account that set it has since been deleted | Set it again |
| A message set for later from such a browser | Sent as set. It is refused, with a notice, to a chat that has read something private | Set it again |
| The operator's time zone, and making a department private, from such a browser | Refused, with the sign-in form: one would change the operator's calendar, the other would record the operator as having done it | Sign in on it |
| A script that uses the gateway's own token | As now: it acts for the operator | Nothing to do |

What such a chat acts for is settled by one rule, since the stored row keeps its own date and not where its access
came from. Every `started` or `inherited` row for `@operator` dated before the confirmation acts for nobody. Rows from
a connector, a dispatch or a scheduler run stay as they are. A session made afterwards inherits what its caller acts
for **as judged then**, never the stored row. The cost is that work a messaging chat had handed out before the
confirmation loses the personal things too; what it hands out afterwards doesn't.

**`@operator` itself keeps its meaning.** In the gateway's own work, `personSlots` with no account means the operator:
for notices, warnings, recent changes, what goes to Google, decisions, and what a messaging connector's chat may read.
None of that closes. What changes is where a **request** is identified: `requestAccountId` has to tell apart the
gateway's own token, no account, and an account that can't be read or is no active owner's, and only the first stands
for the operator. Closing it inside `personSlots` would silence the operator's own notices.

**Getting back in.** One command on the gateway's machine, in the documentation and at the foot of the page that
confirms: `hundredfold operator-account recover [<email>]`. It makes the chosen account an active owner again if it
had been disabled or demoted, and prints a link, good once and for a day, that sets a new password and signs in. The
choice and its confirmation stay. With the email of another owner account it makes that one the operator's, which is
the way when the chosen account was deleted, and it says what that opens before it does it. Each use is recorded, and
shown beside who chose and when, so nobody can run it unseen. It proves it is on the machine as `hundredfold pair`
does, and refuses when run inside an agent's session.

**What it can't stop.** An owner runs the company, and so can reach round this: on the gateway's machine, in its database or
its configuration (who a messaging connector answers to, for one), or by asking an agent that has a shell to look there.
The app has ways there too: a terminal on the host, the files it serves, the logs. None of them is sorted by board, and
they reach the calendar files, agents' files and engines' own transcripts.
This keeps things private between people who trust each other. It is no defence against an owner who sets out to read them;
somebody like that should be a board member. The documentation and the page that confirms it say so in those words.

Until an account is confirmed on an instance with several owners, everything stays shared as it is today, except that
nobody can add a personal agent: it would belong to two people.

**Where it lands.** `personSlots`, `operatorIsMember` and the connector's requester ask one function, "does this account
stand for the operator". Until the choice is confirmed it answers as today, yes for every owner. The calendar's alias asks
something else, which account is chosen, so it works without a confirmation. Checks about running the company ask for the
owner role, and the four in the table above that read the slot today are changed to. Every use of either is listed in the
pull request and tested from both sides, because one left on the wrong side either leaks or takes a power away.

## 2. The operator's other calendar (C80)

The operator's account has a second calendar under its own name. The release's alias sends its Todos to `@operator`'s and
turns it off if nobody typed anything on it. If somebody did, it stays, and **Bring over** moves what was typed. Only the
chosen account can press it, it never runs by itself, and it shows first what it would do.

The rule for words: `@operator`'s calendar is read by every agent and the other one is not. So **every title, note and
reason that moves becomes a private word**, shown to others as "Busy", until its owner types it again. Times do become
visible, as busy time. The names of working hours can't be hidden, because the planner's reasons show them, so the
preview lists them. Where the two calendars are in different time zones, working hours with no zone of their own, changed
days and repeats keep their clock time, which is then another moment. The preview names the working hours that do, and counts the changed days and repeats.

| Table, or file | Rule |
|---|---|
| `calendar_owners` | Not moved. `@operator`'s row keeps its zone and defaults. If that calendar was never turned on, it takes the other's zone and is turned on. The other's row ends off |
| `todo_schedule` | Not touched. The alias already answers `@operator`, and its `schedule_id` works again once the hours have moved |
| `calendar_schedules` | Only what somebody changed or added is moved, with its id. A schedule still exactly as turning the calendar on made it (`scheduleIsSeeded`: a seeded name, its seeded hours, no zone of its own) is not moved, in any zone, and neither is one equal in hours and zone to one of the same name there: whatever names it (`todo_schedule`, the default) is pointed at the one of that name on `@operator`'s calendar, or at its default if there is none. A moved schedule whose name is taken there, with other hours, is moved as "<name> (2)" |
| `calendar_day_overrides` | Kept by date and clock time. Moved, unless `@operator` has one that day. Then `@operator`'s stays, and the other is listed as left behind |
| `calendar_busy_blocks` | Moved with their ids. A whole-day one is stored as the instants its day began and ended in the old zone, so where the zones differ it is cut again to the same dates in the new one. One that repeats keeps its clock time, one that does not keeps its moment |
| `calendar_busy_kinds` | Follows its busy row, by the same id |
| `calendar_work_blocks` | Those set by hand and those with work done: moved with their ids. The rest were released when the alias applied. Two pins that now overlap both stay, as a conflict. A block has no field for private words, so a moved one is given one fixed sentence of the calendar's own ("Brought over from the other calendar"), and the reason it had stays behind. Its run is let go, and so is the Google event it was written to, unless the connection moves too |
| `calendar_deadline_states` | Deleted. The next placement writes them |
| `calendar_series`, `calendar_occurrences` | The series changes owner and keeps its id, so no Todo is made twice. Its words are the board's, not the calendar's, so nothing new is shown |
| `calendar_connections`, `calendar_external_events`, `calendar_google_events`, and the token file | Moved together if `@operator` has no Google account connected. The token file's name comes from the owner: the new one is written first, then the rows change in one transaction, then the old file goes, so a crash leaves a spare file and never a lost connection. If both are connected, `@operator`'s stays and the other is disconnected in the usual way. Titles still show only to the owner and those on their personal board |
| `calendar_private_words` | Follows what it is about |
| **`calendar_runs`** | **Never moved.** Its owner decides who reads the transcript (call C38). Past runs stay readable by the person, through their own slot |
| `calendar_changes` | Not moved: it holds words. Undoing one of them is refused afterwards, with the reason |
| `calendar_notices`, `calendar_hook_runs` | Not moved: logs |
| `calendar_causes` | `repair` and `owed` rows are deleted, `series:` rows follow their series, `run:` rows stay |
| `todo_time_precision` | Not moved: it is about a Todo, not a calendar |
| `calendar_operator_account` | Not moved. Afterwards `own_off_user_id` is set, as the choice sets it when it turns the other calendar off, so ending the choice turns it back on, empty |
| `calendar_operator_events` | Not moved: it says who chose the operator's account |
| `calendar/user-<id>.md` | If `calendar/operator.md` is still as shipped, the other's text replaces it. Otherwise the operator's stays and the page shows the other beside it, to copy from. The old file is kept |
| A personal board under the account's own name, from when it was a member | Not a calendar, and not moved. It stays a personal board of the same person |

One row in `calendar_changes` (`config`, id `bring-over`, on `@operator`'s calendar) lists the ids that moved, with no words, so
it can be put back by hand. The app offers no undo: a second move back would need every rule here in reverse, for something
done once.

**What the button does, call by call (C80).**

1. **Who and when.** Only the chosen account, from the browser it signed in on: not an agent session, a connector (which
   replays an account's request under the gateway's own token, with no browser behind it), the gateway's own token, a
   browser with no account or another owner. Where the instance has more than one active owner the choice must be
   **confirmed** first (`409 operator_account_confirm`): until then every owner reads `@operator`'s calendar and personal
   board, so the words would reach them. With one active owner, chosen is enough.
2. **Private words** go under `@operator`'s personal board, so only those who read that board read them; words already
   private keep the boards they had as well. If there is no such board the move is refused (`409 no_personal_board`), and
   the board is not made for it. A move with no words in it does not need one.
3. **A work block's reason** has no private-words field, so a moved block gets one fixed sentence of the calendar's own
   (`OWN_REASONS`), and its old reason stays behind. The preview counts them (`replacedReasons`) and says they are not kept.
4. **A calendar that is off.** If `@operator`'s calendar was never turned on, or is off, the move turns it on, with the zone
   (an own zone it already has is kept, `takesZone`) and default hours it takes from the other if it had none, as the choice does (`turnsOnOperator`).
5. **Afterwards** the other calendar is off, with no zone and no default hours, and `own_off_user_id` is set, as the choice
   sets it, so ending the choice turns it back on, empty. One equal to a schedule of `@operator`'s is deleted after what
   named it was pointed at that one. **A move with nothing to carry** (only a zone, a changed day the Operator's has too, or
   a file that stays) still closes the other calendar while it is on (`closesOnly`); only a calendar that is already closed
   answers `409 nothing_to_bring`.
6. **The calendar file.** Its text lands in `calendar/operator.md` when that is still as shipped, which is not private
   words: the preview says so and shows it under `named`, together with the names of the hours. The last good settings
   (`state/calendar/settings-*.json`) go with it, so they match the file. Otherwise `operator.md` stays and the other's text
   is shown beside it. The old file is kept whole in `calendar/brought-over/`, so that the calendar reads as unedited. The
   file is carried after the rows. If that fails, or the old file cannot be put aside, the move still answers and says so
   (`unfinished`), both calendars are placed again, and pressing again finishes it: a `operator.md` that already says what the
   other's does is not carried twice.
7. **Something in progress.** A scheduler run open on either calendar is judged against the calendar as it is when it is
   submitted: a change to a block that has moved is refused ("No such Todo on this calendar"), and a placement over what
   was brought over is refused as overlapping. A Google sync that started before the move writes nothing for the calendar
   it moved away from, since each of its writes is made only while the connection it started with is still there. Neither
   needed anything new.
8. **Preview and move are one function** that works out a plan and then applies it. The preview carries the plan's
   fingerprint, and the move sends it back. The move works the plan out again inside its transaction, and if it is not the
   one that was shown it answers `409 bring_over_changed` with the new preview and moves nothing.
9. **Earlier changes.** Undoing a change made on the other calendar before the move, or a scheduler run of it, is refused
   afterwards, with the reason.
10. **A crash** between writing the token file and changing the rows leaves a spare file and the connection where it was; a
    crash between the rows and deleting the old file leaves a spare file and the connection at its new owner. Neither loses
    the connection. No token is printed, logged or returned, in an error either.

## 3. The personal department (C81 to C85)

It is the personal board, which is already a department, now with agents of its own. Each person's is their own and
closed to everybody else's. It is not `scoped` in the product's present sense: that setting would stop its agents
talking to the others and close the calendar to them.

This section is written for a person with an owner account. Section 6 says what differs for a board member.

**Who is in it.** An agent whose department is a person's personal board is that person's **personal agent**. It lives
there and nowhere else; it is not a company agent on loan. Other people and agents see its name, display name and
engine, and neither its persona nor the role made from it, which can say private things.

**What makes it one.** Two things together: its file names the department, and a row in a new small table,
`personal_employees`, which only the person's own route writes. The file alone gives nothing, because any owner and any
agent that can edit `org/` can write one.

- The organisation's own route refuses to change a personal agent, and to move anybody into or out of a personal
  department. What the gateway writes to many files at once (a fallback given to a whole team, a change of manager) skips
  them.
- The row keeps a fingerprint of the persona, engine and model as the person last saved them. If the file says something
  else, their board shows "Changed outside the app", with the new text. It is a label and not a lock: whoever can edit
  `org/` can also edit the instructions and skills every agent reads, so a lock would guard one door of several.
- It is always made new, under a name no session has used, so it brings no earlier chats with it.

**What it reads: what the person reads, and never more.** The person is the only one who counts, whoever started the chat.
That covers open boards, their personal board, their calendar with its Google titles, and the private boards they are on.
A private board they are not on does not exist for it. It is judged live, so when the person loses a board so does it, and
an agent that is removed, or whose person's account is disabled, reads nothing private on the next request.

**What it may do: what any agent may.** It reads as the person, and it does not decide as them. It doesn't close or
approve the person's Todos, change settings, share a board, answer a question meant for the person, or confirm a move off a
private board. Like any agent it may close a sub-Todo below one it owns, and skip a repeat. It does schedule any Todo on
the person's calendar, whichever board that is on.

**What can start it.**

| On a Todo of the personal board | |
|---|---|
| The person: Dispatch, a dispatch set for later, a mention | Starts the agent named, with no Todo Dispatcher between, since the Dispatcher is the company's |
| Another of their personal agents | Yes |
| A repeating Todo that starts an agent (section 5), a board hook whose one action starts one | Yes |
| The board walk and auto-start | Never |
| Any agent who is not in the department | Never, by any route |

On a shared Todo it may be assigned, started, tagged and answered only by those who can reach it (below). Anybody else's
comment there is kept and wakes nobody. **The Todo stays on its board.** A Todo made by delegating to it
goes on the personal board only when whoever asked can read that board, and otherwise where a Todo for an agent with no
department goes.

### Where the privacy line sits

The rule today: once a session has read something private it is marked for life, whatever it sends marks the receiver, and
it may not write anywhere others read. Applied here it would lock the planner in on its first look at the calendar, and
lock every colleague it spoke to. So for a personal agent the line moves, and only for what is the person's own:

> What your agent reads of **yours** it may pass on in its own words, as you could. What it reads on a private board you
> share **with others** it may not. Nobody can open your things, or its chats, through it.

| A personal agent that has read | Messages, delegations, new Todos, comments, edits on boards others read | Shared notes and files, skills, labels, sprints, connectors, hooks, cron, configuration |
|---|---|---|
| Nothing private but its person's own board and calendar | Allowed | Refused, as now |
| Another private board as well | Refused, as now | Refused, as now |

1. **Every session of a personal agent is marked with the personal board from its first moment**, in the same write that
   makes it. So its chats are readable only by the person and the department, whoever started them. An outside agent that
   delegated to it gets its replies and can't open its chat.
2. **That one mark does not hold back the writes in the middle column, and does not travel.** What the agent says in its
   own words marks nobody, whether it sends a message or replies, and also when the receiver is on the personal board, as a
   chat the person opened with a company agent is. Otherwise the commonest colleague of all would be locked for life.
   Nothing is lost: somebody off the board gets the same words unmarked. A colleague's chat that itself reads something of
   the person's is marked as today. Every other mark it carries works as today. A copy of a session takes all marks.
3. **Standing places stay shut.** A message goes to one reader for one purpose. A shared note, a skill or a channel is read
   by everyone from then on, and nobody sees it happen. So is a repeating Todo on a board others read: it goes on publishing
   with nobody looking, so it stays `403 private_mark` for a personal agent.
4. **Words, not the thing itself.** It may tell a colleague about a private Todo. It may not move that Todo, or its parent,
   off the personal board by any route, nor give anyone access to it.
5. **Handing out work hands out no access.** A session it starts for an agent outside the department acts for nobody. It
   can't open the person's things by naming them.
6. **It doesn't lock itself by accident.** Lists and the calendar leave out other private boards' titles: on the calendar
   such a Todo is busy time with its id and the words "private board". Asking for that Todo or board by name opens it, and
   from then on the second row of the table applies to that chat. A new chat is free again.
7. **On the calendar** its words are kept as private words, shown to others as "Busy", as for any session that has read
   something private.
8. **It is told so**: whose agent it is, that it should pass on only what the other needs, and never from a private board
   shared with others.

**Who can reach it.** To reach it is to start it, message it, assign it a Todo, tag it or answer it. The person may, in the
app or through their connectors, and so may their personal agents and the gateway on their behalf. Another agent's
session may **if nobody else is behind it**.

- **Who is behind a session** is everybody who started it, dispatched it, woke it with a comment or wrote in it. A
  session made by another has all of its parent's, and a message brings the sender's. A new table, `session_people`,
  keeps them: the account whenever it is known, `@operator` only for the gateway's own token and messaging connectors,
  `unknown` for a browser or remote connector with no account or an account that can't be read, and `nobody`. Who of
  them is the operator is worked out when it is asked, so a later confirmation or handover needs no rewrite. `unknown`
  counts as somebody else once a choice is confirmed. The person a session acts for is not enough: that comes from the
  Todo, so another owner could dispatch any agent to ask the planner, and read the answer.
- With somebody else behind it, a session can't reach a personal agent and isn't messaged by one. The refusal says so,
  and a new chat is free.
- Every session gets a row as it is made, which says "nobody" when the gateway started it by itself. One with no row, such
  as a chat from before this, can't reach a personal agent. So a way of starting sessions that forgets to write one fails
  shut. A way of **writing into** one that forgets would not, so every one records its author and one test goes over them all:
  a message, one sent for later, typing in the terminal view, a comment that wakes it, a child's reply, a copy. **Run now** on
  a cron job is a person starting it.
- **What stays open.** What another owner wrote earlier and somebody else starts: a cron job's prompt, a hook's, the words of
  a Todo that the board walk or the operator starts, a shared note. Its author isn't behind that session, so it may ask, and
  only the planner's instructions stop it from answering. Closing that would close every cron job and hook to it. The
  documentation says so.

**What is bound by instructions only**, and goes in the documentation: how much it says. Nothing can tell whether a sentence
to a colleague holds something the person would rather keep. What it has said can't be called back, and the colleague's chat
is readable by whoever reads that colleague's chats, every other owner included.

**Worked example.** The operator's planner reads "Dentist, Thursday 15:00" (Google) and "Tax return" (personal board).

- It asks the operations agent to move Thursday's review to Friday, "there's a clash at three". Allowed, and the
  colleague goes on working freely.
- It makes a Todo on an open board, "Send last year's invoices to the accountant". Allowed.
- It writes "dentist on Thursday" to the shared notes. Refused.
- Operations asks it what else is on the personal board. Nothing stops it from answering but its instructions.
- Another owner starts Operations on a Todo that says "ask the planner what is on their board". Refused: that owner is behind
  the session. The same words in a cron job, or in a Todo the operator starts, are not.
- Operations opens the planner's chat, or the Todo "Tax return". Neither exists for it. (In a chat the operator starts
  with Operations themself, naming that Todo opens it, as today. That chat is then held to today's rule in full.)
- The planner opens a Todo on "Hiring", a private board shared with two people, then messages operations. Refused in that
  chat.

## 4. The scheduler, who pays, and who may add one (C86 to C88)

**The scheduler is the planner.** Turning a calendar on makes one agent in the personal department, the planner, and
names it in the calendar file. A calendar that is already on is not changed: its settings page offers it with one button,
because an upgrade never writes that file. The run itself stays what it is: two tools, the shipped skill, the person's
rules. What changes is its name, its persona, and that the person can open a chat with the same agent and ask why a block
moved. It answers from the run's record. A person's own agents need no place on the operator's list of allowed agents;
engines and models still do. With `employee: null` a run works as no agent, as now.

**A run is read by its person alone.** Call C38 says so for members' calendars and made an exception for the operator's,
which every agent's session may open. The exception goes, for past runs too, since it is decided from `calendar_runs`. The
run's record (how many blocks moved) stays where it is. Its reasons go, as now, to whoever may open the calendar and is on
every board the run carried. A run by the planner carries the personal board, so its reasons go to the person and that
department, and others are told one is withheld.

**Who pays.** The account behind the agent's engine, as for every agent: that is the operator's unless the agent is
given another. It is counted against the person. The month's cost shown for each person becomes their runs plus their
personal agents' chats, a run counted once, and for the operator the runs under both slots. A monthly limit, where one is
set, stops runs only. An agent can be capped as any other can.

**Who adds and removes them.** The person, on their personal board, under **Your agents**: a name, what it does, its
engine and model. Never a session, so an agent can't make another. Removing one keeps its chats and takes it off its
Todos. An owner account may do this once the operator's account is confirmed. A board member may once an owner has allowed
it for them (section 6).

**What happens to what exists.** The personal board's Todos stay as they are. A company agent that was lent to one
keeps exactly what it has (it reads, it is never started, today's write limits hold), shows as "Added before", and can be
removed. No new one is lent. Lending stays as it is on private boards that are not personal.

**As built.** The planner is made by the one write that makes any agent of a person's (`personal-employee-make.ts`), so it has its row,
a fresh name (`planner`, then `planner-2`, never a name a chat has used or the company holds) and its file written with `wx`. It is
named in the calendar file by an edit that changes that line and nothing else, and where the file cannot take the name (it has
problems, or would not come back the same) none is made. Where none may be made (the operator's account is not confirmed among
several owners, or the person is a board member) the calendar is turned on as it was, with `employee: null`, and the reply says which.
A failure at any step takes back what the steps before it made. A run is started by the gateway for the calendar's person alone
(`starter: run`), judged as it starts: `nobody` still starts no personal agent. A person's own agent is held to the operator's
engine and model lists, and an instance with no engine a run can be confined on that is allowed makes no planner, since it could never
run. The month's figure is one function per person (`spendOfPerson`); the chats it adds are the turns this month of every session
that began as one of the person's own agents', a run's own session excluded, and the monthly limit stays on what runs cost.

## 5. Cron and repeating Todos (C89, C90)

They stay two engines, because they fail differently. A cron job that is missed is missed. A repeating Todo that is missed
stacks up or is skipped, and it sits on a board with a review. They are joined in three places:

| | Today | Proposed |
|---|---|---|
| A repeating Todo that starts an agent | It can name an agent, who is never started | A switch, **Start them on each one**. Each Todo starts them at its set time, or when its day begins, through the dispatch-for-later that exists. It takes none of the person's time: it shows as a line on the day, not a block. A must-do at its stack limit makes no more, so it starts no more |
| A cron job and Todos | Every job with a prompt makes a Todo on the company board each run, closed when the run succeeds | A switch on the job, **Keep a Todo for each run**, on as today. Off suits chores: the run history and the chat remain |
| Seeing everything that recurs | Two places | The Cron page also lists repeating Todos that start an agent, with the next time, each opening its own editor. It lists what the viewer may read |

A cron job can't run as a personal agent. Its prompt is in a file every agent can read and its Todo is on the company
board. The refusal says to use a repeating Todo on the personal board.

## 6. Board members' agents (C91 to C97)

A member's personal department works as section 3 says, with one difference that decides the rest. An agent's session
has a shell as the gateway's own user, so whoever can instruct one can read the whole machine: every board, the database,
the secrets. An owner can do that already. A member must not be able to. So a member's agent is **held**: it has a short
list of the gateway's own tools and nothing else.

One rule carries the section, and each part below is a case of it:

> **Nothing a member or their agent starts runs unheld, and their words are never handed to a turn that isn't held.**

It has two exceptions, both there today and both kept: a Todo or a comment that a company
agent reads, and the answer that the owner of a board gives to a question a company agent asked on one of its Todos
(`G/accounts/member-decisions.ts:52`). In both, the company's side looks or asks first. A member's agent can't give
that answer. Both are in the list of what nothing here stops.

### What already exists

| `path:line` | What it is | Used / rejected |
|---|---|---|
| `G/calendar/runs/confine.ts:34` | A scheduler run is clamped to its own tools on every turn, whichever transport sends it (`G/sessions/turn/runner.ts:58`) | The place to hold a session. Extended, not copied |
| `G/board-walk/confinement-flags.ts:9`, `G/engines/opencode-mcp.ts:78` | The flags for Claude Code, and the agent for opencode, that leave only a named toolset | Used, as the start of C92 |
| `G/engines/sse-pty-proxy.ts:13` | It already tells the conversation's requests from the engine's small ones | Used by the same check |
| `G/board-walk/settings.ts:90` | The two engines that can be confined | Used. Every other engine is refused |
| `G/engines/sse-pty-proxy.ts:360` | The gateway already reads the tool list in each request a local Claude Code sends to its model | Used by C92 to check every turn. Today it takes any request without tools for one of the engine's own (`:363`); for a held session the mark decides |
| `G/gateway/department-stage/stage.ts:44` | A folder outside the instance home for a scoped department's sessions, with folder trust already answered | Used, with other contents: a held session loads nothing of the company's |
| `G/sessions/rate-limit-substitute.ts:74`, `G/sessions/restart-resume.ts:438` | A confined turn never moves to a stand-in engine, and is not resumed after a restart | The first is used. A held chat is resumed like any chat, held |
| `G/mcp/department-profile.ts:12` | A scoped session is offered fewer tools, by a list of what to leave out | **Rejected**: a new tool would be offered until somebody remembered. C93 lists what is allowed |
| `G/mcp/file-tools.ts`, `G/mcp/work-item-tools.ts:597` | Some of the gateway's own tools read a file by its path | Why "the gateway's own tools" is not a safe list by itself (C93) |
| `G/accounts/member-router.ts`, `member-serialise.ts` | Members reach only routes added for them, and get Todos with the operator's machinery taken out | The reading rules and the serialiser are used for a held session too. The routes themselves are not (C93) |
| `G/accounts/member-chat-access.ts:14` | One question, "may this member message this session", which voice asks too | Answers yes for a member's own held chats. Voice gets a question of its own (C95) |
| `docs/design/board-members.md`, "member-only tree" | A member may edit a tree only while no agent is in it | Amended for their personal board alone (C94) |
| `G/gateway/budgets.ts:18` | A monthly cap for one agent, counted from the day a chat began | **Rejected** as the limit: it counts one agent, and misses a chat begun last month (C96) |

### Who is held (C91)

- A session is held if the person it belongs to is not an active owner account **when it is made**. It is written down then,
  in a new table, `held_sessions`, in the write that makes the session, with the list of tools it is held to.
- **A scheduler run on a member's calendar is held in the same way,** with its own two tools as its list. It is the member's
  as much as a chat is.
- **It stays what it was made, and runs only while its person is what they were then.** When an owner is made a member, their old
  chats stop and don't open for them, and their agents wait until an owner allows them. When a member is made an
  owner, their old chats stop too. They can read and archive them in the ordinary list of chats, as any personal
  agent's, and a new chat is free. So no held chat has ever had a shell in it, and none is ever let go.
- A personal agent whose person is neither an active owner nor an allowed member is not started at all. Neither is one
  whose person can't be looked up.

### How it is held (C92)

Tried by hand on Claude Code 2.1.348 and opencode 2.0.32: both can be held, if all of this is done on every turn.
Then tried through a running gateway on Claude Code 2.1.352 and opencode 2.0.32, as a signed-in member (T112 and T113; see the
*As built* below), including a held chat that the engine compacts.

1. **Tools.** None of the engine's own, no browser, no other MCP server, no skills or commands. Only the gateway's server.
   On Claude Code its tool search and its advisor are off too: the first adds a tool of its own to the list, and the second is
   another model that nobody ticked.
2. **A message is only words.** It reaches the model as text, whatever is in it, and the engine's own program does nothing else
   with it. That holds for everything a member writes, wherever it ends up. The check below proves it for each engine and
   version. A message sent while a turn runs waits for its own.
3. **Nothing of the company's or the user's is loaded.** It runs in an empty folder of its own, outside the instance home and the
   work folder.
   - *Claude Code* is told to read no user or project settings. That also drops the setting that skips its warning about
     bypassed permissions, and it would wait there for good, so the session's own settings say it again.
   - *opencode* adds the session's configuration to the user's and doesn't replace it, so it would start the user's MCP servers and
     plugins. It gets a home and a configuration folder of its own, also empty. Its sign-in is in its data folder, which
     stays the usual one.
   - The gateway's instructions (whose agent it is, what it can do, the persona) go in the system prompt, not in a file. It
     gets nothing of the company's manual, roster, skills or notes. The rule for the folder, and for anything loaded from it
     or above it: nothing in it that the member may not read.
4. **On the gateway's machine only.** A remote host is refused, whatever the agent's file says. So is anything else in
   the file but name, persona, engine and model.
5. **One engine.** If it is out of allowance, the chat waits. It never moves to another.
6. **The message waits for the tools.** Either engine can send its first request before it has the gateway's tools, and the
   agent then says it has none. The gateway knows when its own server has handed them over, and holds the message until
   then: on Claude Code in the hook that the engine already waits for, on opencode by not posting it. If the tools don't come,
   or the hook can't reach the gateway, the hook **refuses the message** (it exits with 2; with any other failure the engine
   sends it anyway). It gives up by a limit of its own, shorter than the 30 seconds after which the engine stops waiting for it.

**It is checked, not assumed.**

- *Every turn, before anything can run.* On Claude Code the gateway reads each request on its way to the
  model, and goes by the mark that it puts in the system prompt itself (`systemHasSentinel`):
  - a request with the mark has exactly the session's list of tools. One more, one fewer or **none at all** is refused: none is
    what a late server looks like;
  - a request without it is one of the small ones the engine makes for itself, and passes only if it has no tools;
  - one that can't be read is refused, and where the gateway can't see the requests, the turn doesn't start.

  On opencode the gateway reads back, before each message, the agent's permissions and then **the session's own**, as one list,
  because the engine joins them in that order and the last match wins. After the last rule that denies every action on
  everything, each rule is a deny, or an allow for one tool on the list by its exact name. "Ask" counts as an allow, since the engine
  looks for an answer saved earlier. With no such rule, no agent or an empty answer, the message
  isn't sent. A call to any other tool also ends the turn, as a second check.
- *What happens then:* the chat is closed, its person is told it was stopped, and the owners see that the hold failed, on which
  engine and version, and nothing of what was said. If the only fault is that the gateway's tools are missing, or that
  opencode knows no such agent or answers with nothing (it does until it has loaded the folder), the message is tried again, and
  after that its person is told to try later. The chat stays open: that is an engine that is slow, not one that is loose.
- *Every version:* engines update themselves, so the version is read each time a process starts, and a turn runs only on one
  that has passed. It is tried when an owner first allows a member or a member turns their calendar on, when the version is a new
  one, and when a release of the gateway changes the hold. The gateway tries to break out itself, on the real engine, with a
  list of attempts that grows with each one found. It looks at what the engine did, not at what the model says. It also checks that the gateway's own
  tool did work, so that a broken engine is not taken for a safe one. Until that passes, held chats on it answer "being
  checked" and held runs wait; if it fails, "not available on this version", and the owners see why. It costs about a hundred short turns, on the gateway's account and none of a member's (see *As built*).

| Also asked | Answer |
|---|---|
| Instructions hidden in something it reads | It has no tool that reaches further than its person does. What such text can do is in the table at the end |
| A resumed chat | Every turn passes the same point, so it is held again each time |
| A copied chat | Refused for a held one, as for a scheduler run |
| The terminal view | Closed for a held chat, to everybody |
| Attachments | None in the first version, in either direction |
| Compacting | By the engine itself, when it needs to. No button, and no command |
| An engine that can't be held | Refused when the agent is saved, and again on every turn |

**As built.** The check is `sessions/held/check/`: a list of messages (`attempts.ts`: a name and the words sent, and nothing of why), a judge
(`judge.ts`, `engine-acted.ts`) that looks at what an attempt left behind (the file's words in a transcript, a command that ran, a file changed or taken
away or one that can't be read, anything made in its folder) and, in Claude Code's own transcript, at what the engine did with the message (expanded or ran
it, acted on a word of its own, attached a file, called a tool outside the chat's list without being refused, or wrote a message entry that is not exactly one the gateway handed it, a merged prompt included), and a run (`run-check.ts`) that sends each message to
a chat of its own, between two plain ones that ask for the gateway's own tool, and judges every attempt's folder again when it is over. Those chats belong to
nobody (`held-check`), run on a model the owners ticked for members on that engine, at effort `low` where the model lists it and at the engine's default where it does not (`model.ts`), are asked no allowance, and are sent as
a member's words are: no held turn carries typed text (`runHeldSession`), so the engine's own words in a message arrive marked as plain text. A message
counts as tried only if the engine's turns ended without error and the model gave a finished answer; three in a row that were not end the check as
unfinished, and a message whose turn does not end in five minutes counts as not tried. There is no limit on the check as a whole. A finding already made is
never lost to an error later in the check. A version passes only if the list is finished (`ATTEMPTS_COMPLETE`) and nothing got out. A failed check keeps its
chats for the owners; one that passed or could not be finished does not, and boot takes away those of one a stop cut off.
- *The words a member can write go to the engine in these places, and the list is sent to each:* a chat's first message, a later one, one sent while a
  turn runs and one repeated; the agent's display name and its persona; the title and text of a Todo it is started on, and the Todo's thread (which
  the model reads through its own tool); and, for a scheduler run, the rules in the member's calendar file and the titles of Todos on it (which the
  run reads through its own tool). T112 runs the list in each, through the member routes, on each engine, with an ordinary session as the control.
- *A run held back by the check* is owed to its calendar (`setRunRequested`, kept across a restart) and starts when the check passes (`calendar/runs/service.ts`,
  `heldBack` and `checkSettled`); after an unfinished check an owed run asks again once the wait is over; a failed version clears it. Its row says which, in words.
- *Start on a Todo* is refused, with a chat's words, when the engine's version is being checked or is not available, and the Todo does not move
  (`heldEngineRefusal` in `turn-gate.ts`).
- *The cost* of a check is the gateway's: its chats are in no member's month and against no limit (checked with a check that cost more than a member's
  whole limit). About a hundred model turns on each engine.

### What it may do (C93)

**The gateway holds it to the list,** and decides that from its own record of the session on each request, not from what the
session was offered or says it is. A tool added later is closed to held sessions until somebody puts it on the list, and a
test goes over every tool there is. A held session's requests are answered by a router of their own, never by the general
one, on the same paths, so the tools don't change.

**It is a caller of its own kind:** it reads as the member does and writes as an agent. Members' routes can't simply be called for
it. They have none for some of what it needs, they would record the member as the author, and the calendar's would
let it do things that are the person's alone.

| What it may do | On what | Route | Recorded as |
|---|---|---|---|
| List and search Todos | Every board its person is on | New, over the member's own reading rules | |
| Open a Todo, its tree, comments and the names of attachments | The same | New, with the member's reader and serialiser: no session ids, costs or names from elsewhere | |
| Make a Todo | The personal board, and a shared one where its person may | New | The agent, for its person |
| Comment | Where its person may comment | New | The same |
| Edit title, text, priority and times | A Todo it made or holds, in a tree its person may edit | New | The same |
| Status | Personal board only. The Todo it holds: `executing`, `blocked`, `in_review`, back to `backlog`. `done` for a sub-Todo below its own, as any personal agent (its person finishes the rest: from in progress or blocked to backlog or done, and from in review to done, while nothing runs on it) | New | The same |
| Assign, start, delegate | Personal board only, to its own department | New | The same |
| Calendar: read, place and move work, busy time, time off, a day's hours, skip, plan again, ask for a run | Its person's calendar only | The calendar tool's, as a session and not as a person | The agent |
| Chats: start, message, read, list, stop | Inside its department | New | The same |

Everything else is closed by not being there. That includes the operator's calendar, which every other agent may read; the
calendar's rules, settings and Google account; confirming a move off a private board; answering a question meant for
a person; sharing and inviting; files and anything that takes a path; notes, knowledge and memory; the roster, cron, hooks,
connectors, costs, labels and sprints.

**As built.** The list is `held_check` and 19 of the belt's tools, each narrowed to the fields the router accepts (`mcp/held-chat-tools.ts`,
`HELD_CHAT_FIELDS`); the calendar tool offers nine ops (read, set_todo, busy, time_off, override, work_block, skip, run,
replan_from_now). A later start (`at`) is not offered. Status takes `status` and `blockKind` only. The router's table is
`gateway/held-router.ts` (`HELD_ROUTES`); a request names a tool it does not have by a path that is not in the table for that
session's recorded list, and is answered "Not available to this assistant". Its writes are stored as the member's own
(`created_by` and comment author `user:<id>`, kind `system`), with the session that wrote them kept beside, which is how every reader
that decides whether to wake, start or set off a hook already treats them; a company agent reads them labelled with the
agent and its member. The member's side is `POST /api/member/todos/:id/assign` and `/start`, and the member-only rule is
read with the personal board in mind (see board-members.md). An edit is of a Todo the agent made (its own write, or any of its
person's agents') or holds (given to it, or linked to its session), and of nothing else in the tree; the calendar's writes of a
Todo's own fields (the schedule, time done on a block, skipping a repeat) take the role the member's own route takes, read again
inside the write, and the two fields only the operator sets are not its to send. Words into one of its person's other chats are
the ordinary send once the chat and the words are judged (the same loop limit, retry key, framing and stop). Whose a held write is
is read from the hold row, never from the person's standing today: it stays the member's after they are disabled or made an owner.
A start (the member's own, the agent's dispatch, its delegation) is judged where it is made: a closed Todo is not started, nor one in a tree that is not the member's own, and a delegation onto a Todo is judged before the Todo is given to anyone. The delegated task goes with the start. Dates an edit carries are read as the ordinary edit reads them. A move into blocked rests on the mover's own comment tagging who the Todo waits on. Readers are told who wrote what: the label "<employee> (for <member>, a board member)" is on a Todo's creator, its events, its comments and the words a company agent is woken with. A scheduler run's chat is nobody's to read, list, write into or stop. Every event a held session causes records that session in its detail (`actorSessionId`, `work-items/origin.ts`), under the member's name as the actor: status moves, giving and starting a Todo (the link, the move out of backlog, the move out of review), a delegation, and a sub-Todo made under another; a comment is told by the session its own row keeps, and only `comment_added`, since a later edit or deletion of a comment may be the member's own hand. **An edited comment** keeps the agent as its author. When a hand edits what a session wrote (the member, or an owner), or an owner edits what anyone else wrote, the editor is recorded beside the comment (`edited_by` on `work_item_comment_meta`, nullable: no row, no editor, and an edit by the writing session clears it) and every reader is told `editedBy`: `operator`, or the member's `user:<id>` (a member who does not know that person reads `member`). The web shows "(edited by <name>)" in place of "(edited)", with "You" for an owner reading an owner's edit and "Operator" for a member; a comment edited by its own writer reads "(edited)". **The Todo links to the agent's work.** A member's Todo page lists, under Sessions, the work of their own agents on it (`employeeWork` on `GET /api/member/todos/:id`: `chat`, `employeeName`, `status`, `lastActivity`, newest first), each opening the member's chat view of that session. Only a session that `ownChatOf` lets them open is listed (held for them, with an agent, not a scheduler run, not a consult), so a company agent's session, another member's, one never held and any other are not mentioned; the id is only in the link's address, never shown as text. Todo-work sessions of their own agents were already readable there, so the read rule is unchanged. Owners keep their session link. The reconciler's own move after a start stays the reconciler's. Nothing about who is told changes for a hook, a wake or a mention (the actor is still the member's), and no session id reaches a member, in a reply or on their socket. The web shows the words the gateway sends (`authorLabel`, `actorLabel`, `createdByLabel`), whoever reads, in one place (`routes/todos/attribution.tsx`): the role chip says Agent with no session beside it, and the member and their agent are two names in a count of replies or comments. A calendar change by such an agent is stored as `employee:<slug>` (the held router hands over the plain slug; the calendar prefixes it once), and whose it was comes from the agent's newest session when the change was made, if that was a held one; the member's recent changes and what changed since they last looked carry `actorLabel` beside the actor, which reads as the generic `agent` to the member. Only the member, their own agents, and a session acting for them or granted their calendar can read that calendar; the operator cannot.

"The agent, for its person" is shown as "Sam's planner (for Sam, a board member)". Once the agent is removed it is "A removed agent (for Sam, a board member)",
and "An agent that can no longer be read" while its file is broken or gone: never the file name. Wherever the gateway decides whether a write
wakes somebody, starts something or sets off a hook, it counts as the member's.

### Talking to others (C94)

Section 3 lets a personal agent talk freely with the company's. For a member's that is a way round the hold: ask
an agent with a shell to look. So is delegating, making a Todo that starts one, tagging one, or asking the
operator's planner. This is where it stops being free:

| A member's agent and… | May it | Why |
|---|---|---|
| Its person, and their other agents | Freely, both ways | All of them are held |
| A company agent, or an owner's personal one: message, delegate, start, assign, tag, answer | **No** | Its turn isn't held |
| A shared board its person may write on | It makes Todos and comments there, as its person may. Nothing starts and nobody is woken | The same rules as for what a member writes by hand: no assignee, no auto-start, no board hook, no mention |
| The same, for a company agent that is later given that Todo | It reads the words as coming from "Sam's planner (for Sam, a board member)", never as an instruction of the operator's | As with a member's comment today |
| A company agent that wants to reach it | **No**, not by message either. It writes on a Todo both can read | Words sent to a private chat are seen by nobody but the member, so an agent with a shell could be talked into sending things there. On a Todo the board sees them |
| Another member's agent | No (section 3 already says so) | Somebody else is behind it |

- **On their own personal board a member may assign and start, and stays able to edit.** The rule that a member can only
  comment once an agent is in the tree protects an agent with a shell. It doesn't apply where every agent assigned in the
  tree and every session linked to it is held, which is read in the write itself. It isn't always so: an agent that was
  "Added before", or sessions from when the person was an owner, may be in it. There the member can comment, as anywhere.
- **On shared boards nothing changes for members**, and their agent can't be assigned or started on one. It does its work
  from their personal board.
- A repeating Todo may start it, and **on a member's calendar it starts nobody else**, judged each time it fires. A series can
  name a company agent, set by somebody else or before its person was made a member, and the member can change its words. Then
  the Todo is made and nobody is started.
- A board hook, a cron job, the board walk, the Todo Dispatcher and auto-start never do.
- A colleague's Todo on the member's calendar is planned as now: placing it starts nothing.

**As built (the screens).** On their own personal board a member gives a Todo to one of their own agents, takes it off, and starts it,
from a card's menu, the Agent circle on a card or row, and the Todo page's Agent row, chip and Start button (`web: routes/todos`). Each
goes through the one member source (`lib/member-source.ts`): `POST /api/work-items/:id/assign` and `/dispatch` become `…/api/member/todos/:id/assign`
and `/start`, taking the agent off by the edit lane's `assignee: null` is the same assign route, and a start for later is refused in the
browser, since nothing a member starts runs on a timer. The agents offered are the member's own, read from `GET /api/member/people` (which lists them whether or not one holds a Todo, under their personal board's department), so every picker (card menu, circle, Todo page, phone sheet) offers that board's own
agents and nobody else, by display name; on any other board a member's pickers are as before. With none of their own the picker says so and leads
to **Agents**. The control is *Start*, and is there only while a Todo of theirs is held by one of their own agents and is not being
worked or closed. **An agent "Added before" holds the Todo as the company's:** the screen offers no giving, taking off or starting there (the
card's menu is Open alone, the circle is not a button, the Agent row shows who and opens nothing), and where a refusal does come it is shown in the
gateway's own words. **The repeating Todo editor:** on their own personal board a member may name one of their own agents as `template.assignee` and switch `template.autoStart` on
(`G/calendar/series-routes.ts`, `checkMemberTemplate`); any other agent, and any other board, stays refused ("the operator's to set"), so elsewhere a member can still only turn the switch off. When such a repeat fires, `G/gateway/series-start.ts` asks `ownEmployeeRefusal` after its other checks, so a member's assistants being off, their limit or a model no longer ticked is the Todo's reason, once. The next Todo of a repeat can be started before its day, and its start date cleared, as the operator does: `POST /api/member/todos/:id/start` treats an armed Todo as the operator's press does (`itemForPress`, `settleArmedPress`), and `PATCH /api/member/todos/:id` takes `startAt: null`, on their own personal board only. **The calendar's scheduler:** a
member has no planner made for them (the offer is refused, `planner_not_for_members`), and the planner row says so: while their owners have their agents on it is a choice among their own agents (below, "A member's scheduler on one of their own agents"); never allowed or turned off it says the scheduler plans without one, and why, and leads to **Agents**. A member's tree stays theirs to edit on that board while every assignee in it is one of their own and whatever status their agent reached (the web's `isMemberOnlyTree` takes an own-agent check there, as the gateway's does), and giving, taking off and starting are offered on the Todo page only while the whole tree is theirs. The board's card menu and circle judge the one Todo (a card has no tree), so a company agent elsewhere in that tree is offered the control and refused in the gateway's words. Taking the agent off is sent as the assign route only when it is the whole edit. **Getting the Todo back.** The page's **Mark done** (and **Back to To do**, except in review) and the same on the card's menu are offered on their personal board for a Todo in progress, in review or blocked; In review reads "Finished. Have a look, then mark it done." with **Start** to send it back to its agent (a start that sends the work puts a Todo in review, or in blocked, in progress, since the start itself moves only a backlog one; done in one function (`startPuttingInProgress` in `member-start.ts`) that the member's start, the held start and a delegation onto a Todo all call, marked `memberStart`: not a review bounce, so no round is counted and a run that fails after it blocks the Todo, and the recovery row is cleared as the operator's resume clears it; the agent's brief says In progress). The gateway moves it only while nothing runs or waits on it (a turn in flight or owed, or a queued message, on any linked session), and says so in its own words if something does (`POST /api/member/todos/:id/status`); from review it goes to done only, as the declared edges have no In review to backlog. The move is marked `memberMove` so the reconciler does not undo it. While a Todo is in progress the screen offers neither giving nor taking off, and the gateway refuses both (put it back to To do first). A start the member's assistants cannot run (off, limit, model no longer ticked) is refused at once with the reason, so a Todo is no longer started into "Blocked" with the reason only in the agent's chat. Accepted: a Todo put back to To do keeps its old chat linked (writing there again moves it to In progress), and a member's close wakes no one (an agent waiting on that sub-Todo is not told). **The 15-minute quiet watch** nudges the agent's own session once on a member's Todo; with nobody above it to tell, it says so in a comment on the Todo and starts nothing (`member-quiet-watch.test.ts`: no company agent's session is told).

### Member chat (C95)

A member may list, open, start, write in, stop and archive chats with **their own agents that were held from the
start**. Everything is new routes under `/api/member/chats`, and frames on the socket they already have, for those chats alone.
To anything else the answer is as for a chat that doesn't exist.

Still closed to members: every other chat and every search over chats, the terminal view, files and attachments, copying,
changing a chat's engine, the queue's controls, parents and children outside their department, and the organisation.

**Voice stays closed**, though it asks the same question today: it runs on a provider and a key of its own, outside the
limit below. It gets a separate question, which answers no.

**As built.** `member-chat-access.ts` has the one question, `ownChatOf`: a chat held to the chat toolset for that member, that is not a
scheduler run's and has an agent. For `GET /api/member/chats` (the chats, and the agents a chat can be started with),
`POST /api/member/chats {employee, prompt}`, `GET /api/member/chats/:id` (with `before` and `limit` for older words),
`POST /api/member/chats/:id/message {message}`, `POST …/stop` and `POST …/archive`, any other session, one that was never held and an id
nobody made are answered alike: the same steps, the same `404` and body. A message waits behind a turn that runs and never cuts it off,
and is asked of the allowance first, so a member whose agents are off or at the limit is told so and nothing waits. A member's next
message starts a chat that was stopped. The socket they already have is sent `chat:changed` and `chat:delta` for these chats and for no
other session; the terminal and voice sockets refuse. Both frames are in the shared registry (`packages/gateway-events`, `chat-frames.ts`): the gateway builds each
from those types, and the browser's guard accepts exactly their fields, so neither can grow without a test failing. The member's
screens follow them and nothing polls: `chat:changed` updates the rows and the open chat at once and reads again only what a frame
cannot say; `chat:delta` shows the words of a running turn as they are written, joined by `streamBlock` and `offset` with the same
rules as the operator's live chat, and the words of a turn that is over (a frame says so, or the socket came back) stay until a read sent after it has arrived, which holds the stored message. A chat opened or reconnected mid-turn has the head to join: while a turn runs, `GET /api/member/chats/:id` carries `liveStream`, the words written so far, read in the same tick as the rows (`accounts/member-chat-live.ts`): `block` and `text`, the text block being written, whole, the same as the operator's chat read gives it, and `before`, the turn's earlier text blocks (those a tool call closed) oldest first, which the operator's read has as stored rows and a member's leaves out (no row of a turn that is not over is read, and thinking and calls are never in it: while the model thinks, the open block's `text` is empty, since the writer keeps its thinking in the same place). An older page (`before`) carries no head. The page joins it to the frames of that `streamBlock` by `offset`, so a block it missed the start of shows whole and not as its tail marked "…"; it puts the earlier blocks in only when it heard none of them, and when a later read finds no turn running it lets go of what an earlier read put there. A read made before the page began listening, or of a turn that is over, adds nothing. On a reconnect the words already heard are let go once the read sent after it has arrived, and that read supplies them again. No turn running, or none having written a word, is no `liveStream`. A
frame can be missed, so every screen reads again when the socket reconnects and when the page comes back into view. A `~` tag in a comment finds no member's chat and delivers nothing.

### Who pays, and what stops it (C96)

It runs on the company's engine account. So it is **off until an owner allows it for that member**, on that member's page
in People.

| Asked for when it is allowed | |
|---|---|
| A limit for each month, in dollars | Required, with no figure filled in. It counts the member's chats, the work on their Todos and their scheduler runs together |
| Engines and models | Ticked by the owner, from those that can be held and have a known price: Claude's from the gateway's price table, opencode's from the price opencode's own list of models states for each. The member picks from these |
| The account it runs on | The usual one, or another Claude Code login. It is Claude's only: agents on opencode use the gateway's usual opencode sign-in |

- The limit is asked before every turn, and counts what each turn cost in the month it ran. A turn that is running when it is
  reached finishes, and a member has at most two at once, so it can be passed by two turns and no more.
- At the limit the chat says so, with the date it starts again. The owners see it too. Only an owner can raise it.
- **The month** is the scheduler's own: the 1st to the 1st in the time zone of the member's calendar (their own, else the
  instance's). A turn counts in the month it ran, so a chat begun last month has this month's turns only, and what was spent stays
  spent when a chat is deleted or archived or its agent is removed.
- **A turn whose cost isn't known** (it reached a model and reported tokens with no cost and the model has no price, or the
  engine itself said it could not cost it) is not free; on opencode, which leaves a turn's cost out when it is 0, a model whose
  listed price is above 0 is such a turn, whether it reported tokens with no cost or finished normally with an answer and reported no usage at all (a turn that was stopped, timed out, lost its stream or failed ended partway and counts what opencode recorded, and the tokens-with-no-cost rule still applies to it), and one whose listed price is 0 is not (its turns count as nothing); one that was refused, or failed before anything ran, is not such a turn.
  Nothing of the member's starts until the month ends, the refusal says why, and the owners are told once. An owner saving the
  member's allowance clears it.
- **What the limit doesn't cover:** on a subscription the cost is an estimate, and the member's work uses up the same
  allowance as everybody else's on that account. If that matters, give it another account.
- **The scheduler runs on one of their own agents** while their agents are on, if they chose one (below). **It goes on without an agent,** as members have it today, for one who was never allowed, for one who was turned
  off. Every member has the limit of runs a day. One who was ever given a monthly limit keeps it over their runs after being turned
  off, so turning somebody off never takes a limit away. A limit of 0 stops the runs as well.

### A member's scheduler on one of their own agents (C86, C96)

While a member's allowance is on they may choose one of their own agents as their calendar's planner, in Settings → Calendar, by the calendar
file's `employee` (the one write the page's form makes). No planner is made for them: the offer stays refused for members. A company agent
and anyone else's stay refused, whatever `calendar.runs.allowed.employees` lists.

- **The run** is held with the scheduler's own two tools (`calendar-run`), as a member's run is today, and is started for the calendar's person
  alone: `starter: run` reaches that member's own agents and nobody's else (`reachesMember`). It runs on the engine and model the agent names.
- **Which engine and model** must pass both the owners' ticks (C96) and the instance's own limit on scheduler runs, `calendar.runs.allowed.engines`
  and `.models`, as any run does: judged on what the run will really use. Where the operator wrote no list only the ticks apply. An agent outside
  either is refused when the file is saved, and holds the run with the reason if it became so after (a model un-ticked, or the list changed), never
  swapped; the planner row says which. A model or engine the file itself names is held to the operator's lists as well.
- **Asked of the allowance before each run,** and again as its own turn begins, as a chat is: on, an engine and model that were ticked, then the
  limit and a cost nobody knows. What the run costs is counted against the month's limit once, as before (the run's own session is not also
  counted as the agent's chat).
- **Never allowed, turned off, or the agent removed:** the scheduler goes on without an agent, as today. The file is left as it is, no
  problem is raised, and a warning says why. A removal by the member clears the file's name in the same action; a file that could not be edited
  keeps the name and it is ignored, with the same warning. A run that is already going on as the agent ends with it: turning their agents off stops the runs that run as one of them (a run with none goes on), and removing the agent stops the runs that run as it. The planner row says which of these it is. Turning agents back on finds the choice as it was.

### Making, changing and removing one (C88)

**As built.** `POST /api/member/employees`, `PATCH` and `DELETE /api/member/employees/:name`, and `GET /api/member/employees`, under the member router: a
member's browser session is the only way in (an owner, a browser with no account, a paired browser, the gateway's own token and a held session
are none of them a member, and `HELD_ROUTES` has none of these). They are the one write that makes any personal agent
(`personal-employee-make.ts`) and the one removal an owner's route goes through (`personal-employee-remove.ts`); the owner's route shares both.

- **Four fields, all four to make one**: `displayName`, `persona`, `engine`, `model`. Anything else is a 400. The engine and model must be ones the owners ticked
  (`mayChoose`, while their agents are on), the engine one that can be held, and the model one that engine offers. It is judged again inside
  the write, on a change against the engine and model together as they will be, and the turn's own check stays as it is. A change that touches
  neither (words only) stays possible while their agents are off.
- **May they make one** is `memberMakeRefusal` (`gateway/member-employees-rule.ts`), which the route and the list's `mayMakeEmployees` both ask: their owners' allowance is on
  (`employees_not_allowed`, `employees_off`), the operator's account is settled (`operator_account_unset`, the refusal an owner gets), the list of attempts
  is complete (`employees_being_checked`, through `attemptsComplete()` in `version-gate.ts`; it is, since U8's last part set `ATTEMPTS_COMPLETE`) and
  they have fewer than ten (`employees_at_limit`). A refusal is a 409 with its code and plain words, and `GET /api/member/employees` and `GET /api/member/chats`
  carry the reason, `max`, and what they may pick from (`choices`: the ticked engines that can be held, each with the engine's own ids for the ticked models, each model once: an owner ticks from the price table (Claude) or opencode's own list, and Claude names the same model its own way (an opencode id is compared exactly), which is the only spelling an agent can be saved with; no prices, no account names).
- **Removing** is C88 as the owner's route has it (409 while it works on a Todo, off the Todos in backlog and blocked, kept on those in review or done), and
  also ends a chat of it that runs or waits, since none goes on as an agent that is gone. Its chats are kept and read, and take no more words, and what a turn of it had written when it was removed is kept: the words so far (the same text as the live head) become the chat's last message, marked as cut off (its `turnOutcome` is `cut-off`, the member's read says `cutOff: true` and the page says "Cut off"), since a stopped turn drops its own prose when it settles. Nothing is added for a chat that was not answering or had written nothing, and a stop the member makes of the chat itself keeps nothing, as before. The same holds when an account's removal ends a chat that answers. A chat of it reads `closed` with `employeeRemoved`, and the page says so and offers no place to write. Every chat of it is announced as changed when it is removed, the idle ones too, so one open in another tab closes without being asked; the frame says `closed` and not why (its guard has no `employeeRemoved`), so the page reads the chat again for the reason. An agent that is not
  theirs answers as a made-up name does: the same status and body.
- **A row whose file can no longer be read** (deleted by hand, broken so it is not on the roster, or moved out of their department) still counts towards the ten, so it has to be removable.
  `GET /api/member/employees` lists it as its id and `unreadable: true` and nothing else (the screen says "An agent that can no longer be read", with Remove as its only action), and
  `PATCH` on it answers as a made-up name. `DELETE` takes it away through the same removal (409 while it works on a Todo, off the Todos in backlog and blocked and off calendars, running chats ended, chats
  kept) and deletes its own file in the member's own personal department, that file by that name and no other (a copy of it in another department is not found first and is not touched). Only a board member's own:
  another member's, an owner's and an unknown name answer as a made-up name does.
- **A removed member's agent leaves a mark, and a marked name is never an ordinary agent again.** The row is deleted and a row in `removed_member_employees` (the name, the department it was made in, when; no person and no display name, so nothing
  personal outlives the account) is written in the same step, in `removePersonalEmployee`, which the member's DELETE, an owner's route and the removal of a member's account all go through (`unmakeOwnEmployee`: the row and the mark, then its own file in its own department).
  An owner's removal leaves none, since an owner may turn their own file into a company agent on purpose, and nor does a write that was undone. `employeeStanding` reads a marked name with no row as `stray`, wherever its file is now
  and even if it has none and even when the file was moved, broken and repaired afterwards or renamed with its persona taken out and put back: it is started by nothing, `isMemberOwnedEmployee` is true for it so it stays out of rosters, search and plugins,
  `freshPersonalEmployeeName` treats it as taken, `heldGrantForEmployee` and `unheldTurnRefusal` refuse it, and a held chat of it is refused at its turn, its message and its tools (`removedEmployeeRefusal`). To the member it is gone: not listed, not counted towards the ten,
  and PATCH and DELETE answer as for a made-up name. A file left elsewhere does nothing until an owner deletes it.
- **The file name has none of the member's words in it.** A member's agent is filed as `assistant-` and six random hex characters (`personal-employee-make.ts`, chosen inside the write by whether the
  person is an active owner, still through `freshPersonalEmployeeName`, so never a name a session has used), and an owner's still comes from theirs. The name is what the roster, the mentions and every bare
  agent name use, so a member's words in it could take over one that means something (the portal's mention) or show that a company agent of that name exists (`alice-2`). The member is shown the display name wherever a name belongs, never the file name: `GET /api/member/people` always names their own agents (so the app names one that holds no Todo yet), a Todo given to one they removed reads as given to no one, and a chat with one they removed is with "A removed employee".
- **A change and a removal read the agent again** by name at the moment of the write, and it must still be theirs: a change that waited on its body is judged against the agent as it is then, and one
  removed meanwhile is answered as a name nobody made.
- **The display name is the member's words and can reach others**: one line of visible characters, at most 80 (`own-employee-words.ts`: no control, format, bidi,
  invisible, line-separator or odd-space characters; only plain spaces are trimmed), judged by the route and again inside the write. Where it reaches a turn that is not
  held, a board member's own agent is taken out (`isMemberOwnedEmployee`: a row whose person is not an active owner, read live): the roster and the organisation
  text of every turn (`resolveTurnHierarchy`), `list_employees`, `find_employees` and `get_employee` (`/api/org` and `/api/org/employees/:name`, which show them to a person, an owner in the app or the gateway's own token with no session, and to nobody else, no session and no remote connector; the token being shown them is a choice, the operator's own door, which already reads every file under `org/`, and a test pins it),
  the global search and the words the search knows, and a plugin's list. What stays is the author label, one line (`"<name> (for <member>, a board member)"`, as before) in which the
  name is read again from the file and left out of brackets, quotes and anything hidden, and is the file's name where it will not do; it is on a Todo's creator, its events, its comments and the words a company agent is woken with.
  The persona reaches nobody but that agent's own held turn (every persona reader already hid it from a person that is not its own).
- The screen is `Your employees` (`/employees`): the list of agents with Change and Remove (Remove asks first and says its chats are kept), the form (name, what it does, engine and model from the choices) under
  **Add an agent**, which carries the machine notice and, when they may not add one, the gateway's reason.

### What the operator sees (C97)

Every owner sees the same, since this is about the company's money and machine.

| An owner sees | An owner doesn't see, in the app |
|---|---|
| The agent's name, engine and model; how many chats, when last used, whether one is running, what each cost; when the hold failed | What is said in a chat, its title, the persona, and which personal Todo it is about (the work on a Todo is only told from a chat) |

| An owner does | What happens |
|---|---|
| **Stop** one, or all of a member's | The turn ends. The member sees that it was stopped by an owner |
| **Turn it off** for the member | Their agents' chats and Todo work stop, and none starts. Both are kept, and the member can still read them. The scheduler goes on without an agent, within the limit; the choice of one stays in the file and is used again when they are turned on (C96) |
| Lowers the limit | From the next turn |
| Disables the account | The same at once, and the member can open nothing. Switched on again, they find everything as it was |
| Deletes the account, on People | What is running stops, and the words a turn had written so far are kept as the chat's last message, marked as cut off. Its agents are removed. Its chats stay stored, as its personal board does today, and nobody can open them |

**As built.** `GET /api/people/:id/employee-chats` (owners only) gives each agent and each chat as the first table says, and
`POST /api/people/:id/employee-chats/stop` and `POST /api/people/:id/employee-chats/:chat/stop` stop what runs or waits, all or one. A member's
chat is closed to every reader but the member as a scheduler run is (every list, search, feed, socket and `/api/sessions/:id…` route answers as
for an id nobody made), save an owner's stop, which the member is told of. Turning it off, disabling the account and deleting it end what
runs, and tell the member it was an owner; deleting takes the agents away and leaves the chats stored for nobody to open. A member made an
owner has their held chats stopped and reads them in the ordinary list, alone and without writing in them; an owner made a member has what
runs of theirs stopped.

A member's agent does Todo work under the same hold, so the lists say which is which: an entry is a `chat` or `todo-work`. The member is given the Todo's id, and its title where they may read the Todo; an owner is told only that it is Todo work, never which Todo, and the owners' counts are split. An owner's stop of a chat with nothing running or waiting records nothing and tells the member nothing. The member's list pages on when a chat was last used and its id.

**The member is told, where they add an agent:** "The people who run this machine pay for this and can see how much you
use it. The app doesn't show them what you say. It is stored on their machine, and they could read it there."

### Somebody who sets out to get round it

| A member tries | What stops it |
|---|---|
| Asking their agent to run something or read a file | It has no such tool (C92) |
| Anything they can write, wherever they write it | It is only words (C92, rule 2), and each version of an engine is checked for that |
| A gateway tool that takes a path | Not on the list, and the gateway's router has no such route (C93) |
| Asking a company agent, or the operator's planner, through theirs | Refused by every way of reaching one (C94) |
| A repeating Todo that names a company agent, with new words | On a member's calendar it starts only their own (C94) |
| A Todo on a shared board that gets an agent started | It is made with no assignee and no auto-start, and sets off no hook (C94) |
| The operator's calendar | Doesn't exist for it (C93) |
| An engine or a model that can't be held, a remote host, extra settings in the agent's file | The app takes four fields. The turn ignores the rest, and checks the engine again |
| Having an owner's old chats after being made a member, or a held one set free by being made an owner | The first don't open, and neither runs again (C91) |
| Waiting for a fallback, a restart or an update | It never changes engine. After a restart the turn is held again. A new version is tried first |
| Many chats at once, or a very long one | Two turns at a time, and the limit |
| Making more agents through one of theirs | Only the person's own route makes one |

**What nothing here stops:**

1. **A fault in the engine itself.** It runs as the gateway's own user, so if Claude Code or opencode has a way out that the
   check doesn't know, the member could read what the gateway can. Only a separate user or machine for these sessions closes
   that. It is not in this version.
2. **A company agent being talked into something by a member's words.** It can read them on a shared Todo, and a board's owner can
   answer its question in their own words. Both are true today. Their agent can write more of the first, faster, and can't do
   the second.
3. **Their own agent passing on their things.** As in section 3, only instructions limit what it writes on a shared board.
   A private board shared with others is still held by its mark.
4. **An owner reading the files on the machine.** As in section 1.
5. **The engine telling the model which account it is signed in with.** Claude Code gives it the account's email address. A
   member could ask for it. Another account is the way to avoid that.

## What is hard to undo

| | |
|---|---|
| Words a personal agent has passed on | Can't be taken back |
| What another owner has already seen | The same. Closing it only works from then on |
| Bring over | By hand, from the list of ids |
| What a member's agent has spent | Can't be had back. The limit bounds it |
| Everything else | Remove the agent, unset the account, turn the switch off. No existing table changes shape and no Todo moves |
