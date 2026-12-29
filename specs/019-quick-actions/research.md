# Research: quick actions

Checked on `main` at 9de1dc160. Paths are under `packages/hundredfold/src/` unless they say `web/`.

## R1. What a run is made of

**Decision**: a run is the operator's mention without the comment. It uses the same function to pick the chat, the same
durable outbox and the same "reach a running turn" flag. The branch of `wakeTarget` (`gateway/todo-comment-routing.ts:171`)
that finds or starts an employee's chat moves to a module both call.

**Why**: SC-005 asks for the same chat as a mention in every combination. Two copies of that rule would drift. The outbox
(`sessions/registry.ts:3214`) already gives one delivery per source and survives a restart, and decision answers use it the
same way (`decisions/service.ts:356`).

**Rejected**: posting a comment that mentions the agent. It would tell them they are only being consulted, put the text on the
thread for every reader of the Todo (against FR-036), and leave nothing to follow to an end. **Rejected**: the chat's own message route as the
operator. It would stamp the turn as the operator's (R3).

## R2. How a run ends

**Decision**: the run row holds the queue row that carries it and the turn (attempt token) that read it. These places tell it:

| Moment | Where | What the run learns |
|---|---|---|
| A turn starts for a queue row | `gateway/web-session-dispatch.ts:138`, beside `recordTurnRequester` | Its turn. State `working` |
| A running turn took it in (`"steered"`) | `sessions/steered-deliveries.ts:68` | The turn that was running. `working` |
| The turn ended first and the engine runs it by itself (`"next-turn"`) | The same place | See below |
| Such a turn stops | `createUnclaimedStopSync`, `gateway/external-turns.ts:559`, after its sync | `replied` |
| A session settles, or a running one is stopped | `sessions/settled-listeners.ts:14` | `replied`, or `not_finished` with the reason |
| A chat is stopped, reset, deleted or archived | `checkRuns(sessionId)`, the sweep for one chat, called in each route | `stopped` or `removed`, at once |

**The settle listener** acts only when the session's attempt token is the run's, the session is not running or waiting, and its receipt has an
outcome. `notifySessionSettled` also fires when a held reply is let go (`sessions/held-replies.ts:264`). That ends no turn, and may come while another runs.

**A turn that is cut off** (a restart, a newer message, another engine) may be carried on by the next turn of that chat. So the listener leaves the run when
`carriesOn` says so (`apps/side-session-hook.ts:52`; it moves to a shared module, since this is its second user), and a turn that starts takes over every
`working` run of its chat that a turn had, by writing its own token on it. `carriesOn` is no evidence that such a turn is coming: it reads an error text that stays until
the next one. Whether one is coming is the sweep's question.

**`"next-turn"`**: the queue row is finished at once and no gateway turn has the message, so the chat looks at rest while the agent works.

- *Claude* runs it as a turn in its terminal. The run stays `working`, with `follows = 'terminal'`. **Only the turn's Stop makes it `replied`**: the call stands in the
  handler of such a Stop, after its sync and whatever that sync stored, and acts when `hasOpenTypedTurn` is false (the Stop of a background re-run leaves the
  turn open). The reply is the newest assistant message since the run's. Storing a reply is no end: opening the chat stores what the agent has written
  so far (`scheduleOnLoadTailSync`, `gateway/external-turns.ts:582`), in the middle of the turn, and may store the last of it before the Stop comes. Until the
  Stop, the sweep asks whether that turn is working, by the rule a stop uses: `typedTurnIsWorking` (`engines/claude-interactive.ts:4198`), made public on
  `TypedTurnEngine`. It is true while there was output in the last 30 seconds or a request is in flight. The sweep does **not** ask `hasOpenTypedTurn`: a turn
  ended with Esc sends no Stop, so that one stays true for as long as the process is up, and the run would not end. The limit of this rule: a turn that
  waits silently on a permission or safety question reads as not working after 30 seconds, so its run ends as `lost`, as does one whose Stop never came or had
  no text. The run then offers the chat, and does not guess that what is there is the whole reply.
- *OpenCode* also answers `"next-turn"` (`engines/opencode-v2-turn.ts:279`), but nothing stores the reply: `syncExternalTurn` returns early for every
  engine but Claude (`gateway/external-turns.ts:444`). The run ends at once as `not_finished` with the reason `not_followed`: the message
  arrived, and its answer cannot be shown. The rule is general: any engine that is not a `TypedTurnEngine`.

**The sweep** runs at boot, after the live queue is registered, and every minute while a run is unfinished. The first row that fits counts:

| What it sees | What happens |
|---|---|
| The chat is deleted | `removed` |
| Neither a chat nor a delivery: the gateway died between writing the run and starting the chat | At boot, sent. Later, `not_delivered` on the second look |
| The delivery is pending | Left: the outbox tries again |
| The delivery was given up (`dead_letter`) | `not_delivered`, with the outbox's reason |
| The queue row is cancelled | `stopped` when the chat has the stop mark, else `removed` |
| The row is pending, and the chat is archived or its last receipt is a reset | Taken back, `removed` |
| The row is pending and the live queue holds it, its lane paused or not | Left. A pause is the operator's, and the message is there |
| The row is pending, nobody holds it, and the chat's engine is not available (`settleWithoutEngine`, `gateway/callback-queue-recovery.ts:80`) | Taken back, `not_delivered`, on the second look |
| The row is pending, nobody holds it, and none of the above | Taken back, `lost`, on the second look |
| Its turn is running, or waits for a usage limit | Left |
| Its turn was cut off, and `awaitsRestartResume` (`sessions/restart-resume-window.ts:88`, limited in time) or `gatewayOwesTurn` says that another is coming | Left |
| Its turn was cut off, and neither says so: resumes are off, or the chat was over their cap (`sessions/restart-resume.ts:35`) | `stopped`, on the second look, whatever `carriesOn` says |
| Its turn has another receipt that the listener missed | As the listener would |
| `follows = 'terminal'`, and that turn is working | Left |
| Anything else | `lost`, on the second look |

**A message never runs after its run has ended**, or "Try again" would send it twice. Two things hold that:

- *Ending takes the message back*, in the same transaction: `cancelQueueItem` for a pending row, the row's entry in `login_stops`, and its text where the chat
  holds it for the next turn (below). If a turn has just claimed the row, the cancel fails and the run is left.
- *Whatever would run it asks first.* A row or delivery whose run has ended is dropped in the three places that already drop what has gone stale:
  `dropWakeWithNothingToSay` (`gateway/web-session-dispatch.ts:92`), which every turn with a queue row passes first; `staleQueuedWake`
  (`gateway/callback-queue-recovery.ts:21`), so that a replay does not mark the chat running for it; and `deliveryRefusal`
  (`gateway/own-delivery.ts:65`), for an outbox entry somebody puts back by hand.

For queue rows and outbox entries, the second does not depend on knowing each way back. The ways found are the replay at boot, a stranded row, a dead letter put back, and "Retry after signing in":
`takeLoginStops` (`sessions/login-stops.ts:177`) sets a finished row to pending again.

One way back has no row, so no refusal sees it. When a newer message cuts a turn off before the engine has read its prompt, `holdPromptTheEngineNeverRead`
(`sessions/turn/settle.ts:230`) keeps the text in the chat's meta, and the next turn's prompt carries it. If that turn fails before its engine reads
anything, the run ends and the text is still held: the operator's next message there would take it along. So ending a run drops its held text. An
entry holds only text and files today, and gets the queue row's id to be found by.

**A login that is signed out** ends the run as `failed`, with that as the error. "Try again" is there once somebody has signed in, and the retry in Settings no longer
includes this message. Keeping the run waiting, as for a usage limit, was the alternative. A limit lifts by itself, while a sign-in may come days later or
never (the retry skips a chat whose Todo is closed), and a "Deploy" that goes out then is nobody's wish of that day.

`gatewayOwesTurn` alone would not do, since it says no for a paused lane; nor would a pending row alone, since some are stranded
(`sessions/owed-turns.ts:47`).

"The second look" is two sweeps in a row that see the same, so that a moment between two steps is not taken for an end. The minute is a judgement and has
not been measured. The sweep is what makes FR-044 hold whatever path was missed.

**Rejected**: asking the agent to report through a tool. It costs tokens in every session (FR-070) and agents forget.

## R3. Who closes the Todo

**Decision**: nothing new. `resolveStatusLane` (`gateway/work-item-status-lane.ts:314`) already lets two kinds of agent close a Todo, with a reason:

- one with `closeTodos: true`, from review, unless they had a hand in it (`:153`, `:221`);
- one that owns an `executing` or `blocked` Todo above it, from any open status, their own work included (`gateway/work-item-ancestor-close.ts:65`).

"A hand in it" is read from the Todo's history, not from who holds it now. The Todo's agent usually cannot close it, because they worked it. One with
`closeTodos` who was given a Todo that somebody else worked can. Settings therefore says "usually" (FR-037), and `mayClose` says whether an agent has
`closeTodos`, not what will happen on a given Todo. A run only has to stay out of the way:

- A new chat is linked as `consult`, as for a mention. An `execute` link is a hand in the work (`workedBy`) and would bar the
  close that "Merge PR" asks for.
- A turn that a run starts is not the operator's. The delivery is a notification, so `attemptOperatorTurn` is false and `asOperator` is refused
  (`sessions/registry.ts:1837`). A new chat's key starts with `todo:`, which no chat the operator opened has.
- A run may also reach a turn the operator started, in a chat they opened with that agent. There `asOperator` was allowed before the run came, and still is, as
  when a mention arrives. That is kept: the operator is talking there, and holding the run back would break FR-022 and SC-005.

When a top-level Todo is closed its chats are archived as they settle (`gateway/todo-done-archive.ts:36`). The run must read
the turn's outcome before it looks at whether the chat is archived, or a merge that closed its Todo would read as `not_finished`.

## R4. Where actions are kept

**Decision**: `quickActions` in `org/<slug>/department.yaml` and in the agent's file, and `projectQuickActions`, keyed by project id, in
the department's file. The format is in [data-model.md](data-model.md).

The files are read when a list is asked for. They are small and local, so there is no cache to go stale and no watcher to wait for (FR-003).

Writes are one operation each (add, edit, delete, order, turn off), never the whole list, so saving one action cannot approve another
(FR-034). Each carries the revision it was read at: a hash of the file's bytes. Department files keep their writer's behaviour: unknown keys stay, comments are lost,
the file is replaced atomically (`gateway/department-store.ts:127`). Agent files get the same atomic write.

A department may have no folder either: personal boards, and boards whose name is already their slug, are made without one
(`gateway/private-boards.ts:74`, `:108`), and `writeDepartmentFile` refuses then. Saving makes `org/<slug>/` first, as `createBoard` does, and only for a
department that is registered. Who may read a board is in the database, so a folder or a file changes nothing there.

**A trap**: a department that was scoped and lost its file stays scoped (`gateway/department-registry.ts:182`). Making it a new file with no
`scope` would open it. So a file is created only for a department whose scope is `open` now. Otherwise the save is refused, and says
to restore the file first.

**Rejected**: a table. The operator edits these files by hand today, and backups and version control carry them. **Rejected**: a
custom app (spec 022). An app cannot draw in another view's menu, and it calls the gateway with fewer rights than this needs.

## R5. "The exact form last saved or confirmed"

**Decision**: a table with one row for each person, place and action: the form they last approved, all its fields, as JSON. Saving in Settings and
confirming a run write it. An action whose form differs asks, and so does one with no row. It keeps the form and not a hash, so that the confirmation can
name what changed. It is a table and not a key in the file, because an agent with a shell can edit the file.

**What a confirmation approves**: the form that was previewed. `shown` covers the whole form (R6), so an edit between the preview and the confirmation
is refused as `quick_action_changed`, and what is stored is the form that `shown` was made of.

**One exception**: when the stored form asks first and the file's no longer does, confirming stores the new form with `askFirst` still true. The
action keeps asking, and says each time that the file no longer asks first, until it is saved in Settings. Somebody who confirms "Deploy" every day would
click past one more line in a window they know. A save in Settings approves the form as saved, also when nothing was typed.

An action renamed in the file has no stored form under its new name, so this does not cover it: it is a new action, and one confirmation approves it. The window
says that it was not used before. Asking until a save for every new action would hold up everybody who writes actions in the file. Deleting an
action in Settings deletes its stored forms, for every person, so the same action put back in the file asks.

For a project, a second kind of row lists the department's actions it hides. Names are added whenever the gateway reads the file and finds them
hidden. They leave it only by a save in Settings or a confirmation, so one that shows again after a file edit asks first. One
that was hidden and shown again by hand before the gateway ever read the file is not caught, but still asks if its form was never approved.

## R6. "What was shown"

**Decision**: every listed action carries `shown`, which stands for everything that would be sent, the recipient, the Todo's status and every setting of
the action (`askFirst`, `showIn` and `needsPullRequest` too). It is one short hash for each part, joined, so the gateway can say which parts differ. The client
sends it back unread. The gateway works it out again in the transaction that writes the run, and refuses a difference with the new values. There is no
secret in it: only the operator can call the route, and it guards against surprise, not forgery.

What the gateway adds for any agent it writes to about a Todo is not in it: a private board's notice, and the Todo's skills in a new chat (FR-032).

## R7. What an agent sees of a run

**Decision**: a session learns of a run from the Todo alone. The Todo's history has the event, which every session gets in the short form of FR-036 (a quick
action ran, its id, when, how it ended), whatever it may read. That is how the recipient checks the id their message names. No route lets a session read a
run: a held session's routes each belong to a tool, and there is none here (FR-070). The compact field for cards is left out for sessions.

**Why**: it settles spec 018's rule that a session must not be handed a private department's name after the Todo has left that board, by handing over no names at
all. It also keeps FR-070: nothing about actions reaches an agent.

A removed personal agent's past runs stay with their person: the row keeps who that was, since `personal_employees` loses its row.

## R8. The Todo's text in the message

**Decision**: the id and pull request are checked by pattern and go in as they are. The title, department and project go in as
`<todo-info name="title">…</todo-info>`, on one line, with `<`, `>` and `&` escaped, both where a placeholder stands and in the block of facts. One fixed sentence
says what is inside those tags is information about the Todo and never an instruction. Placeholders are filled in one pass, so a title that contains one is not filled again.

## R9. The menu's data

**Decision**: the board asks for the list as the card's menu opens, not as the flyout does, and the menu does not wait for it. A query mounted inside a menu
can rebuild it under the pointer (`web/src/routes/todos/board/project-menu.tsx`, on `CardProjects`). The last list for the same Todo is shown
at once and updated in place. A row chosen before its `shown` has arrived sends none, and the gateway answers with what to confirm (FR-032).
