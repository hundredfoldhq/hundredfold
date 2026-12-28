# Board hooks

A board hook does something when a Todo changes. It can start an agent, run a command or send a message to a chat app. For example, you
can have a reviewer start whenever work is finished, or get a Slack message when a Todo is blocked.

Hooks live in `config.yaml`. A new home has none, unless you chose the [software team](software-team.md), which brings two.

## Add a hook

Add a `hooks` list to `~/.hundredfold/config.yaml`. This one starts a reviewer when work in Engineering is ready:

```yaml
hooks:
  - name: check-finished-work
    event: todo.status_changed
    match:
      to: in_review
      department: engineering
    action:
      spawn:
        employee: qa-reviewer
        prompt: "{{todo.id}} is ready. Check it and comment with what you find."
```

Save the file. The next change on the board uses it, with no restart.

Every hook needs a `name` of its own, in small letters, digits and hyphens. Set `enabled: false` to keep a hook without running it.

You can also ask an agent to write the hook for you.

## See what your hooks did

Open **Hooks**. The page lists each hook with its last result, and every run with its Todo, its outcome and a link to the chat it started.
You can filter the runs and turn a hook on or off. To change a hook, edit the file.

A hook with a mistake in it is skipped, and the page says what is wrong. The others keep working.

## Choose the event

| Event | When |
|---|---|
| `todo.created` | A Todo is created |
| `todo.status_changed` | Its status changes |
| `todo.assigned` | Its agent changes |
| `todo.delegated` | An agent hands it to another agent |
| `todo.dispatched` | **Dispatch** or Auto-Dispatch starts it |
| `todo.commented` | Somebody comments |
| `todo.scheduling_changed` | Its dates or calendar settings change |
| `todo.session_detached`, `todo.session_reattached` | You [take a chat off it](session-detach.md) or put it back |

There are calendar events too: `calendar.time_off_changed`, `calendar.busy_changed`, `calendar.block_changed`, `calendar.synced` and
`calendar.at_risk_changed`.

`event` can be a list, to use one hook for several.

## Narrow it down

Everything under `match` is optional, and all of it must fit. Give a list to accept any of several values.

| Key | Matches |
|---|---|
| `from`, `to` | The old and new status: `backlog`, `executing`, `in_review`, `blocked`, `done`, `cancelled` |
| `department` | The Todo's department |
| `label` | A label it carries |
| `assignee` | The agent it is assigned to, or `operator` for you |
| `actor` | Who made the change: `operator`, `employee` (any agent), `system`, or one agent's name |
| `reviewAddressee` | Whose review it is waiting for: `operator` or `employee` |
| `level` | `top` for a Todo of its own, `sub` for a sub-task. Closing a Todo also closes its open sub-tasks, and each one counts as a change |

A sub-task can be in another department than its parent. A hook with both `department` and `level: top` then doesn't fire for it when the parent is closed.

`backlog` is the column called **To do**, and `executing` is **In progress**.

For calendar events, only `actor` applies.

## Choose the action

A hook can have more than one action.

### Start an agent

```yaml
action:
  spawn:
    employee: qa-reviewer
    prompt: "Check {{todo.id}}: {{todo.title}}"
    effortLevel: medium      # optional, as are engine and model
```

The agent gets a chat of its own, linked to the Todo. It is there to help. The Todo stays with the agent it is assigned to. Each start
uses your AI account.

### Send a message

```yaml
action:
  notify:
    connector: slack
    channel: "#updates"
    text: "{{todo.id}} needs you: {{todo.title}}"
    thread: "1712345678.123456"   # optional
```

`connector` is the name of a [connector](connectors.md) you have set up.

`thread` posts in one thread instead of the channel, on Slack and Discord. On Slack it is the timestamp of the thread's first message, and on Discord the
thread's own ID. Keep it in quotes, or the number can be rounded.

### Run a command

```yaml
action:
  command:
    run: ./scripts/on-review.sh
    cwd: /srv/work           # optional
```

The command runs with `/bin/sh` on the gateway's machine, in the instance's home folder unless you set `cwd`. It receives the details of
the event as JSON on standard input. The main ones are also in variables: `HUNDREDFOLD_HOOK_NAME`, `HUNDREDFOLD_HOOK_EVENT`,
`HUNDREDFOLD_HOOK_TODO_ID`, `HUNDREDFOLD_HOOK_FROM`, `HUNDREDFOLD_HOOK_TO` and `HUNDREDFOLD_HOOK_ACTOR`.

## Use details of the event

In `prompt` and `text`, `{{…}}` is replaced by a value:

| Write | You get |
|---|---|
| `{{todo.id}}`, `{{todo.title}}`, `{{todo.status}}`, `{{todo.department}}`, `{{todo.assignee}}` | The Todo |
| `{{todo.project.name}}`, `{{todo.project.ref}}` | The Todo's project, such as `Website` and `platform:website` |
| `{{from}}`, `{{to}}` | The old and new status |
| `{{text}}` | The comment, or the note with the change |
| `{{actor.employee}}` | The agent that made the change |
| `{{prUrl}}` | The first GitHub pull request linked from the Todo |
| `{{payload}}` | Everything, as JSON |

A detail that doesn't exist becomes empty text.

## Example: tell me when I'm needed

```yaml
hooks:
  - name: tell-me-blocked
    event: todo.status_changed
    match: { to: blocked }
    action:
      notify:
        connector: slack
        channel: "#updates"
        text: "Blocked: {{todo.id}} {{todo.title}}"

  - name: tell-me-review
    event: todo.status_changed
    match: { to: in_review, reviewAddressee: operator }
    action:
      notify:
        connector: slack
        channel: "#updates"
        text: "Ready for you: {{todo.id}} {{todo.title}}"
```

`reviewAddressee: operator` leaves out reviews that go to another agent.

## Example: let a reviewer close the work

Give the reviewer `closeTodos: true` in its [file](agents.md#let-an-agent-close-todos). Then it can check a finished Todo and close it:

```yaml
hooks:
  - name: review-and-close
    event: todo.status_changed
    match: { to: in_review, label: auto-close }
    action:
      spawn:
        employee: release-reviewer
        prompt: >
          Check {{todo.id}} against its description. If it is right, close it and say why.
          If not, comment with what is wrong.
```

## Limits

- Hooks react to changes, not to time passing. For something regular, use a [cron job](cron.md).
- A hook that fails is not tried again.
- A hook doesn't fire again on changes made by the agent it started, so it can't go round in circles. Set `allowReentry: true` on the
  hook to permit it.
- On a [private board](private-boards.md), only `spawn` works, and only with an agent that is on that board. On a personal board, no
  hook runs.
- Runs are kept for 30 days.

## Related

- [Todos](todos.md)
- [Connectors](connectors.md)
- [Alerts](alerts.md)
- For contributors: [how it works](internals/board-hooks.md)
