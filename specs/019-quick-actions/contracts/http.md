# Contract: HTTP

Every route here is the operator's alone in this version (FR-030). A board member reads runs by a route of their own. A `place` is `department:<slug>`,
`project:<prj id>` or `agent:<name>`, in the query or body, never in the path.

| Who asks | Answer |
|---|---|
| The operator: the web app, or an account with the owner role | As below |
| An agent's session, in no scoped department | 403 on every route, reads too: `OPERATOR_ONLY_ROUTES` (`gateway/control-plane-routes.ts:12`) |
| An agent's session in a scoped department | 403: `REFUSED_ROUTES` (`gateway/department-scope/rules.ts:120`) |
| The remote connector | 403: none of them is in its list (`gateway/remote-mcp/rules.ts:25`) |
| A board member's agent | 404: none of them is in `HELD_ROUTES` (`gateway/held-router.ts:60`) |
| A board member | 404 on these routes. `GET /api/member/quick-action-runs/:run` is added to `MEMBER_ROUTES` (`accounts/member-routes.ts:81`) |

The four kinds of session learn of a run from the Todo's history, in its short form, through the routes and tools they read the Todo with today
(research R7). Each route is also named in `gateway/private-read-rules.ts`, or its enumeration test fails: those under `/api/work-items/:id/` as `todo-gate`,
which refuses a hidden Todo before the handler runs; `/api/quick-actions` and `/api/quick-actions/places` as `projects`, narrowed by the handler; the
run's `GET` as `todo-gate` too, though its path names no Todo, so its handler asks `canReadTodo` for the run's; and those with no `GET` as `write-only`.

A place the caller may not read, or that does not exist, is a plain 404.

## Using an action

### `GET /api/work-items/:id/quick-actions`

```json
{
  "places": [ { "place": "department:platform", "name": "Platform",
    "actions": [ {
      "name": "Merge PR", "icon": "pull-request",
      "recipient": { "name": "tomas", "displayName": "Tomas Reyes" }, "starts": "now",
      "pullRequests": ["https://github.com/example-org/platform/pull/412"],
      "asks": [], "unavailable": null, "shown": "…"
    } ] } ],
  "setUpAt": "department:platform", "problems": 0
}
```

`places` is in the order of the spec, without empty ones. `starts` is `now`, `next` (a turn is running) or `new_chat`. Looking must not change anything:
the chat is found without taking the employee's
row for the Todo. `unavailable` is `{ code, message, sentAt? }`. When the
recipient would need a new chat, whether one can start is judged here too, by the checks a mention's new chat passes (`planSpawn`, `gateway/todo-employee-session.ts:145`),
without starting it. A cancelled Todo, and an operator's personal board with no agents of
their own, answer `places: []` and `setUpAt: null`.

### `POST /api/work-items/:id/quick-actions/preview { place, name, pullRequest? }`

What the confirmation shows, whether or not the action asks: the entry above for that pull request, with `message` (filled in, as it will be sent), `todo`
(`id`, `title`, `department`, `project`), `asks`, and `differs`: the settings of the action that differ from the form this person last approved, `askFirst` first when the
file no longer asks first, or `null` when they have approved none. The window names each one, and for `askFirst` says that it will go on asking
until it is saved in Settings (research R5). It writes nothing. It is a `POST` so the address holds no names.

### `POST /api/work-items/:id/quick-actions/runs`

`{ place, name, requestKey, shown?, pullRequest?, note?, confirmed? }`

| Answer | When |
|---|---|
| 202 `{ run }` | Written. The delivery is under way or in the outbox |
| 200 `{ run }` | This `requestKey` was used on this Todo already: the same run, sent once |
| 409 `quick_action_confirm` with a preview | It asks, and `confirmed` is not true; or `shown` is missing |
| 409 `quick_action_changed` with a preview and `changed: [part]` | `shown` is not what would be sent now, or a setting of the action is not as it was then. `confirmed` does not get past this: it confirms what `shown` stands for |
| 409 `quick_action_unavailable` with `unavailable` | As in the list, judged again, a new chat that cannot start among them. No run is written |
| 404 `quick_action_gone` | The action is not there, or does not show on this Todo now |
| 400 `quick_action_invalid` | `note` over 2,000 characters; `pullRequest` is not one of the Todo's; no `requestKey` |

In one transaction: judge again, write the run and its event, store the approved form when `confirmed` (research R5), and claim the delivery when there is
a chat. Then deliver, or start the chat.

### `GET /api/quick-action-runs/:run`, and for a member `GET /api/member/quick-action-runs/:run`

A run (data-model.md, Read shapes). 404 when the caller may not read its Todo. A member who may read the Todo and not the action's place gets the short form.

### `POST /api/quick-action-runs/:run/seen`

Clears a finished run's mark (FR-042). Moving the Todo to done as the operator does it too.

## Setting up

### `GET /api/quick-actions/places`

`{ departments: [{ place, name, count, projects: [{ place, name, archived, count }] }], agents: [{ place, name, displayName, count }] }`,
only those the caller may read, archived departments and projects last. Another person's own agents are not in it. System agents are not either.

### `GET /api/quick-actions?place=…`

`{ place, name, file, revision, actions, problems, turnedOff, inherited? }`. `actions` are as in the file, each with `usable`, `problem?`, `changed`
(it will ask: FR-034, with the settings that differ), and `mayClose` for a named recipient: whether they have `closeTodos` (research R3). A project also
gets its department's actions as `inherited`, each with `state`: `on`, `turned_off` or `replaced`.
`problems` names what cannot be tied to one action, a file that does not parse among them. `revision` is `none` when there is no file.

### Writes

All take `{ place, revision, … }` and answer as the `GET`.

| Route | Does |
|---|---|
| `POST /api/quick-actions { action }` | Adds one at the end |
| `PATCH /api/quick-actions { name, action, confirm? }` | Replaces that action's fields. A rename follows into `turnedOff` of the department's projects |
| `DELETE /api/quick-actions { name }` | Removes it, with every person's approved form of it. Projects' `turnedOff` entries for it go too |
| `PUT /api/quick-actions/order { names }` | The same names in another order |
| `PUT /api/quick-actions/turned-off { name, turnedOff }` | A project alone, for one of its department's |

`POST`, `PATCH` and "Copy from…" (a `POST` for each) store the form of the one action they save as approved, also when a `PATCH` changes nothing: that is how a
change made in the file is agreed to. Order, `DELETE` and turned-off approve no other. Every write makes `org/<slug>/` when a registered department has none (research R4).

| Error | Status | `code` |
|---|---|---|
| The file is not at `revision` | 409 | `quick_actions_changed`, with the current `GET` body |
| A field breaks data-model.md | 400 | `quick_action_invalid`, with `field` |
| The name is taken in the place | 409 | `quick_action_name_taken` |
| 30 are there | 409 | `quick_action_limit` |
| A project replaces the action being renamed, so both will show | 409 | `quick_action_rename_shows_both`, unless `confirm` is true |
| The file does not parse, or its department is confined and has lost its file (research R4) | 409 | `quick_actions_file` |
