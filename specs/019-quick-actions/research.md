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

**Decision**: the run row holds the queue row that carries it and the turn (attempt token) that read it. Three places tell it:

| Moment | Where | What the run learns |
|---|---|---|
| A turn starts for a queue row | `gateway/web-session-dispatch.ts:138`, beside `recordTurnRequester` | Its turn. State `working` |
| A running turn took it in | `sessions/steered-deliveries.ts:68` | The turn that was running. `working` |
| A session settles or is stopped | `sessions/settled-listeners.ts:14` | `replied`, or `not_finished` with the reason |

A turn that is cut off and carried on (a restart, a newer message, another engine) hands the run to the next turn of that chat. The test for
that exists: `carriesOn` in `apps/side-session-hook.ts:52`. It moves to a shared module, since this is its second user.
When the engine runs the message by itself after the turn (`"next-turn"`), the reply arrives as an external turn, so the run ends
at `gateway/external-turns.ts:403`.

A sweep, at boot and every minute while a run is unfinished, asks of each one: is a delivery pending, a queue row waiting, a turn
under way or owed (`sessions/owed-turns.ts:65`)? When none is, for two sweeps in a row, it ends as `not_finished` with the reason `lost`. That is what makes FR-044 hold
whatever path was missed.

**Rejected**: asking the agent to report through a tool. It costs tokens in every session (FR-070) and agents forget.

## R3. Who closes the Todo

**Decision**: nothing new. An employee with `closeTodos: true` may already move a Todo from review to done with a reason
(`gateway/work-item-status-lane.ts:221`), unless they had a hand in it (`:153`). A run only has to stay out of the way:

- A new chat is linked as `consult`, as for a mention. An `execute` link is a hand in the work (`workedBy`) and would bar the
  close that "Merge PR" asks for.
- The delivery is a notification, so `attemptOperatorTurn` stays false and `asOperator` is refused (`sessions/registry.ts:1837`).
- The Todo's own agent can never close it, whatever they are allowed elsewhere: that is the self-review ban. Settings says so (FR-037).

When a top-level Todo is closed its chats are archived as they settle (`gateway/todo-done-archive.ts:36`). The run must read
the turn's outcome before it looks at whether the chat is archived, or a merge that closed its Todo would read as `not_finished`.

## R4. Where actions are kept

**Decision**: `quickActions` in `org/<slug>/department.yaml` and in the agent's file, and `projectQuickActions`, keyed by project id, in
the department's file. The format is in [data-model.md](data-model.md).

The files are read when a list is asked for. They are small and local, so there is no cache to go stale and no watcher to wait for (FR-003).

Writes are one operation each (add, edit, delete, order, turn off), never the whole list, so saving one action cannot approve another
(FR-034). Each carries the revision it was read at: a hash of the file's bytes. Department files keep their writer's behaviour: unknown keys stay, comments are lost,
the file is replaced atomically (`gateway/department-store.ts:127`). Agent files get the same atomic write.

**A trap**: a department that was scoped and lost its file stays scoped (`gateway/department-registry.ts:182`). Making it a new file with no
`scope` would open it. So a file is created only for a department whose scope is `open` now. Otherwise the save is refused, and says
to restore the file first.

**Rejected**: a table. The operator edits these files by hand today, and backups and version control carry them. **Rejected**: a
custom app (spec 022). An app cannot draw in another view's menu, and it calls the gateway with fewer rights than this needs.

## R5. "The exact form last saved or confirmed"

**Decision**: a table of fingerprints, one for each person, place and action: a hash of all its fields. Saving in Settings and confirming a run write
it. An action whose hash is not there asks. It is a table and not a key in the file, because an agent with a shell can edit the file.

For a project, a second kind of row lists the department's actions it hides. Names are added whenever the gateway reads the file and finds them
hidden. They leave it only by a save in Settings or a confirmation, so one that shows again after a file edit asks first.

## R6. "What was shown"

**Decision**: every listed action carries `shown`, a hash of everything that would be sent, of the recipient and of the Todo's status. The client sends it back. The gateway works it out
again in the same transaction that writes the run, and refuses a difference with the new values. There is no secret in it: only the operator can call the
route, and it guards against surprise, not forgery.

## R7. What an agent sees of a run

**Decision**: any session that reads the Todo gets the short form of FR-036 (a quick action ran, its id, when, how it ended), whatever it may
read. The message names the run's id, so the recipient can check it is real. The compact field for cards is left out for sessions.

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
