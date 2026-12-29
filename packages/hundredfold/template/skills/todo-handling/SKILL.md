---
name: todo-handling
description: Create, assign, update, review, and archive Hundredfold Todos through the typed work-item tools
---

# Todo Handling Skill

Use this skill for deliberately authored, durable work ownership and status tracking. Todos are the live company ledger. Search before creating a duplicate.

## Find the right Todo

- Use `list_work_items` for recent work or structured filters such as `status`, `source`, `assignee`, `department`, and `needsAttentionFor`.
- Use `list_work_items` with `rootsOnly: true` for an objective-level view, `parentId` for one Todo's direct children, or `rootId` for a whole Todo family.
- Use `search_work_items` when you have text or several filters. It requires at least one real filter.
- Both read the running sprint unless you say otherwise, and read every sprint when none is running. The result's `sprintScope` says which, so a scoped page is never mistaken for every Todo. Pass `sprint` (a name or id, `active`, `none`, a list of those, or `all`) to read others. Use `sprint: "all"` for anything that must see everything: before you decide a Todo is not already tracked or file a new one, a sweep that reports on every Todo, or a lookup you cannot place in a sprint. `parentId`, `rootId` and `needsAttentionFor` already name their own subject and read every sprint. `get_work_item { id }` is a direct lookup and is never scoped.
- Use `get_work_item` before changing a Todo so you understand what it asks for, its assignee, source/provenance, and current status.
- Use `get_work_item_tree` when the work has child Todos; it returns the nested breakdown and roll-up.
- Sprints group top-level Todos into time-boxed sets the operator plans on the board. `list_work_items { sprint }` and `search_work_items { sprint }` read a sprint's name or id, `active` (the running one), `none`, a list of those, or `all`; `get_work_item` shows a Todo's sprint. A new top-level Todo joins the active sprint by default, whichever way it is created (the web form, `create_work_item`, the HTTP API, a cron run, a delegation), and is made with no sprint, and no error, when none is active. `create_work_item { sprint }` overrides that: a name, id or `active` names one, and `null` or `none` opts out and creates the Todo with no sprint (leaving `sprint` out is the default; `null` is not the same thing). A department-scoped session cannot name a sprint at all, so it always takes the default. `edit_work_item { sprint }` moves a top-level Todo (a name, id or `active`; `null` takes it out on edit). An unknown name is refused listing the open sprints, and a sub-Todo takes no sprint of its own, so it gets no default either and follows its top-level Todo. A retried create under the same `idempotencyKey` returns the Todo the first call made and never places or moves it. A root that sits in a sprint cannot be made a sub-Todo, so a Todo you mean to create and then re-parent with `edit_work_item { parentId }` needs `sprint: null` on the create (or a sprint edit taking it out first), or better, `create_work_item { parentId }` in the first place. A sub-Todo follows its top-level Todo, and a finished Todo stays in its closed sprint. Sprints scope what the operator sees, not what gets started: the board walk and dispatch ignore them.
- `edit_work_item { parentId }` changes a Todo's parent after creation: a Todo id makes it a sub-Todo of that Todo, `null` detaches it to a root, and its own sub-Todos move with it. It needs standing over the Todo and the new parent, takes no `sprint` in the same call, and is refused for a cycle, a closed parent, the depth cap (3), a root still in a sprint, a finished Todo leaving a closed sprint, a department boundary or archived department, and a Todo in review going under a parent an agent is working. A detached sub-Todo is the operator's to review; one made a sub-Todo is its new parent owner's.

The statuses are backlog (shown as **To do** on the board), executing, in_review, done, blocked, and cancelled. A Todo with an owner that has not started sits in backlog with its assignee set. Assigning a Todo, or moving it on the board, starts nothing: a dispatch does.

## Departments that confine their people

A Todo's department is its top-level Todo's. In a `scoped` or `dedicated` department (see `docs/org.md`), only some agents may hold its Todos: a scoped agent holds only its own department's Todos, and only members hold a `dedicated` department's. An assignment, delegation or create that breaks that is refused with the reason; choose someone who may hold it, or `@operator`. If your own session is scoped to a department, every Todo outside it reads as not found, your creates land in your department, and you assign and delegate only to its members. A Todo in such a department can name only the skills the department allows in its `skills`; a scoped assignee reads them from `.claude/skills/<name>/SKILL.md` in its own directory, not `skills/`.

## Who may move a Todo where

Agent sessions work inside the open statuses: pick work up or put it down (backlog ↔ executing), hand it to review and take it back (executing ↔ in_review), and stop or resume it (any open status ↔ blocked; comment why first, tagging the person it waits on, then move it with no note). Closing a Todo (`done`), cancelling it, reopening closed work and archiving are the operator's. The gateway refuses them to every agent session, reviewers included, with two exceptions below: the owner of a Todo above it, and the coordinator.

The first exception is the owner of the tree. If you are the assignee of a Todo that is executing or blocked, you may move any Todo below it (a child, a grandchild, any depth) from in_review to `done` with `update_work_item` and a `note` saying what landed and where, including work you produced yourself. You may also close one below it from backlog, executing or blocked, whoever created it, when it is a duplicate or no longer needed: the `note` gives the reason and, for a duplicate, the Todo that carries the work, and the close is recorded as without review. The same standing lets you turn off a duplicate's auto-dispatch with `set_work_item_dispatch { autoStart: false }`. Close bottom-up, since a Todo with open sub-Todos cannot be closed, and let any other session still working a Todo stop first. A root Todo has nothing above it, so its review is always the operator's: move it to in_review and wait.

The second exception is the top-level coordinator session the operator is talking to, which carries no agent identity of its own and was opened from the web console or a chat connector. In exceptional circumstances it may close a Todo as `done` on the operator's behalf: `update_work_item` with `status: "done"`, `asOperator: true`, and the operator's reason in `note`. The reason is required. The audit event records the operator as the actor and names the calling session, and the reason is posted as a comment on the Todo. `asOperator` does nothing else: cancelling, archiving and reopening stay with the operator, and closing a Todo's open descendants along with it stays on the human surface. The coordinator may use it only on a turn the operator's own message started (a message they typed in the web console, a first prompt they sent, or a message that arrived in a chat connector's own conversation). A message from another session, a delegation brief or a sub-Todo's report landing in the chat is not the operator talking: `asOperator` is refused there, so after a callback ask the operator to close the Todo instead of closing it yourself.

An agent the operator has granted `closeTodos` (see "Closing Todos" in `docs/org.md`) may use `asOperator` too, in the same way and only for a Todo in review, while the operator is talking to it in a web chat the operator opened with it, and only on a turn the operator's own message started. A delegation brief, a message from another session or a sub-Todo's report landing in that chat is not the operator talking, and neither is a connector chat, a delegated, cron or child session: there `asOperator` is refused. A chat that is itself the Todo's working session cannot close it (the self-review ban).

## Shape the hierarchy

One operator outcome should normally map to one root Todo. A checklist does not imply one Todo per item. Keep procedural steps, commands, and release checklists in the root Todo body, comments, or session activity.

Only independently assignable or independently reviewable deliverables become child Todos. Create child Todos with `parentId`:

```json
{
  "title": "Verify release artifacts",
  "parentId": "ACM-42",
  "body": "Check the release artifacts.\n\nDone when: checks pass and evidence is attached."
}
```

If another skill asks for one Todo per checklist step, use engine-local progress tracking unless each step passes this durable-work boundary. This Hundredfold Todo doctrine governs the company ledger. Keep trees shallow and outcome-shaped; do not turn implementation procedures into ledger clutter.

## Projects

A department may group its Todos into projects. `list_departments` gives each project's ref, `department:project` (a private department's once you name it, as in `list_work_items { department }`), and that ref goes wherever `department` does: `create_work_item` files the Todo there, `list_work_items` and `search_work_items` read its Todos, and `move_work_item_department { id, department: "platform:website" }` moves a Todo between projects of its own department (`platform:-` takes it out of them), open to whoever may change its labels. A sub-Todo is always in its top-level Todo's project, so set it on that one. A ref with no such project is refused; agents do not create projects.

## Create and assign

Create a Todo only for durable work that needs an owner or review trail:

```json
{
  "title": "Verify release candidate",
  "body": "Run the release checks and attach the evidence.\n\nDone when: typecheck, tests, lint, and build pass with command output.",
  "department": "engineering"
}
```

1. Search for an existing item covering the same outcome.
2. Call `create_work_item` with a concise title and a body that gives enough context to act and says, testably, what done looks like. There is no separate acceptance field: the criteria belong in the body.
3. Call `assign_work_item` next: creation never carries an assignee, so assignment is always its own second call. Verify the agent with `get_employee` or `find_employees` first.
4. Use `delegate_task` instead when the assignee should start immediately; it can use an existing `workItemId` or create and link a new Todo atomically.

Do not invent provenance during creation. Each owning company surface records its own source provenance.

### Auto-dispatch and the Todo you will work yourself

Assigning a Todo, or changing its status, starts nothing. A session starts when the Todo is dispatched (`dispatch_work_item`), or when the board walk starts it from the backlog. To keep the board walk away from a Todo, pass `"autoStart": false` to `create_work_item`, or later to `set_work_item_dispatch`. That flag is the only opt-out; a label does not do it. Set it when you create a Todo you will work from this session, or one that should wait for a hand-over by message. `get_work_item` shows the flag under `dispatchConfig`; `set_work_item_dispatch { autoStart: true }` restores the default.

A Todo can also wait for a date. Pass `startAt` (an ISO date or timestamp, beside `dueAt`) to `create_work_item` or `edit_work_item`, and the Todo Dispatcher will not start it from the backlog before then: neither `dispatch_work_item` nor the board walk starts it early, and the refusal names the date. The Todo keeps its status and assignee while it waits; it is not parked or blocked, and it becomes startable the moment the date passes. `edit_work_item { startAt: null }` clears it. A start date after the due date is refused. A start date holds only that Todo's first start through the Dispatcher: its sub-Todos keep their own, work already under way is restarted regardless, and a `delegate_task` or a comment that wakes an agent starts a session regardless. `get_work_item` and `list_work_items` return it as `startAt`.

## Comments are the record

A Todo's comments are its conversation: questions, decisions, handoffs and evidence go there, with `comment_work_item` (pass `parentCommentId` to reply in a thread). The gateway records the session that wrote each comment from your verified identity, and the Todo page links it; never write your session id into the body yourself.

Who a comment wakes:

- **`@agent`** wakes that agent on this Todo, in a comment or a reply. If they already have a session on it, even an idle one from days ago, the comment is delivered there; otherwise one is started, with your comment as its brief. A tagged agent is consulted, not handed the work: the claim stays with whoever holds the Todo.
- **A reply** reaches the session that wrote the comment it answers. Reply to the comment itself (its own `parentCommentId`), not the thread root, or it goes to the root's author. Reply when the thread needs something from you, not to acknowledge: replies between sessions on one Todo are capped.
- **The portal's name** (`@coo` for a portal named COO), from the operator only, wakes the org root on this Todo when no agent heads the org. An agent cannot tag it: to put something in front of a person, comment what is needed, tagging the person it waits on (the person responsible `get_work_item` shows, else `@operator`), then block the Todo.
- **A person.** `@operator`, or a board member by the tag `get_work_item` shows beside their name (`@usr_` and twelve hex digits), hands the comment to that person. It wakes no session; the person reads it on the Todo.
- **Anything else.** A comment with no mention is recorded only and wakes no one. To get someone's attention, mention them.

One agent has one session per Todo. A delegation or dispatch to an agent who already has a session on the Todo lands in that session, which takes the Todo's claim and reports to whoever delegated it. To run the next phase of a long Todo with a clean context, delegate it with `freshSession: true`: that session is ended and a new one is started and linked in its place, so the Todo keeps a live run behind it. Never stop the session and `spawn_session` a replacement: an unlinked session does not count as the Todo's run, and the Todo is blocked.

There is no separate approval step. When the operator must choose between options, ask with `ask_decision` (next section); when work is blocked on anything else, comment what is needed, then stop it in blocked; when it is finished, hand it to the operator in in_review.

## Ask the operator to choose: `ask_decision`

When the next step depends on a choice only the operator can make, and you can name 2 to 4 options, call `ask_decision` instead of writing a prose comment and moving the Todo to `blocked`:

```json
{
  "question": "Which storage should the cache use?",
  "options": [{ "label": "SQLite", "detail": "no new dependency" }, { "label": "Redis", "detail": "shared across hosts" }],
  "recommended": 1,
  "todo": "ACM-42"
}
```

- Always give `recommended` (the option number, counting from 1) and a one-line `detail` per option; `context` carries what the operator needs to decide. Other (free text) is on by default; pass `other: false` to offer only the listed options.
- With `todo`, the gateway posts the decision on the Todo as a comment, moves the Todo to `blocked` (waiting on the operator) and shows the operator a card. Do not comment or call `update_work_item` yourself. When the operator answers, the Todo returns to `executing` and the answer wakes your session. End your turn right after the call.
- Only the session executing the Todo can ask on it, and a Todo holds one open decision at a time: withdraw yours (`ask_decision { withdraw: "<decision id>" }`) before asking another. Without `todo` the decision goes to your own chat; use that when you hold no Todo.
- Keep comment + `blocked` for a blocker that is not a choice between options: missing access, an external event, a dependency on another Todo, or an open question with no options to offer.
- Routing does not change: an ordinary question, or a decision a manager can make, still goes to the manager or coordinator first. `ask_decision` is for what only the operator decides.

## Keep status honest

- Worker finished and ready for review: `update_work_item` to in_review with a note naming artifacts, checks, and remaining risks. The note is required: it is the review handoff, and the gateway posts it on the Todo as a comment.
- Cannot proceed without an external change: comment the concrete blocker, what would unblock it and from whom (and your recommendation), tagging the person it waits on, then move to `blocked` with `update_work_item`, keeping the assignee. Comment first, status second: the gateway refuses a note on a move to `blocked`, and refuses an agent's move to `blocked` when it has posted no comment in the last 15 minutes since the Todo's last status change, or when that comment does not tag the person the Todo waits on (the person responsible when a board member is set and still has access, else `@operator`; a tag inside a code span does not count, and a `dependency` block needs none); that comment is what the card and the operator see as the reason. `blockKind`, `unblockHint` and `parkedUntil` stay valid on the move.
- Waiting on other Todos: when the work cannot start or finish until another Todo is done, link it first (the other Todo `blocks` this one), then move this one to `blocked` with `blockKind: "dependency"`. It stays in `blocked` (it does not go back to `backlog`) and waits on work, not on a person, so it stays out of the operator's Needs-you list and the card names the Todos it waits on. When it has Todos that block it, every one of them is `done` and none of its sub-Todos is open, the gateway releases it to `backlog` by itself once no session is still working it (a cancelled blocker does not release it; `autoStart: false` keeps it unstarted). `parkedUntil` may be set with it. A block with no blocking Todo (a parent waiting on its own sub-Todos) is not released by the gateway: it ends when the sub-Todos finish and you move it on.
- The operator must choose between options: `ask_decision` with `todo` (see "Ask the operator to choose"), not a comment and a status move.
- A manager decision, or a decision with no options to offer, is required: the same as a blocker, with the options in the comment and the required tag (the person responsible, else `@operator`); add the manager's `@name` as well when they decide.
- Finished work waits in in_review for its reviewer: the operator, who closes it, or for a sub-Todo the owner of a Todo above it, who closes it with `done` and a note. A root Todo always waits for the operator. No one else marks a Todo `done`.

Example:

```json
{
  "id": "wi_example",
  "status": "in_review",
  "note": "Implemented the requested change; typecheck, tests, lint, and build are green. Evidence is attached to the child session."
}
```

Archiving (`archive_work_item`) and cancelling are the operator's decisions: an agent that finds obsolete clutter says so in a comment instead.

Moving a Todo to another department is the operator's too (a ref into its own department only changes the project: see "Projects"). `edit_work_item` cannot do it and `assign_work_item` never crosses departments. When the operator asks in their own chat to move Todos, call `move_work_item_department { id, department, includeSubtasks? }`: `includeSubtasks: true` takes the whole tree, otherwise only the Todo asked about moves (its sub-Todos stay unless a scoped department's boundary takes them along). The answer lists what moved, what was already there and what was refused and why. IDs keep their prefix when a Todo moves. From any session the operator is not talking through, a move to another department is refused: ask the operator instead. An agent can make one only with the `closeTodos` grant, in a web chat the operator opened with it, on a turn the operator's own message started.

Delegating onto a Todo that already exists asks for standing over it: its owner, that owner's manager, or the org root. The top-level orchestrator session holds that standing over any Todo despite having no agent identity. A session spawned beneath it does not inherit it.

## Review loop

1. A reviewer calls `get_work_item` and inspects the linked execution session, the handoff comment and any separately supplied evidence.
2. The reviewer's findings go back to the producer, as a comment on the Todo or to the session that asked; the reviewer does not move or close the Todo.
3. The producer fixes what was found while the Todo stays in executing, then hands it to in_review with a fresh summary.
4. The operator reads in_review and closes the Todo, or sends it back with a comment.

Report Todo id, title, assignee, status, verification result, and next owner. Do not create a second Todo merely because the first is blocked or under review.
