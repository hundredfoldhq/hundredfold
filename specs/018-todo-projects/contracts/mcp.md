# Contract: MCP tools

No tool and no parameter is added. `department` takes a ref wherever it is taken today.

| Tool | Change |
|---|---|
| `list_departments` | Each row carries `projects: [{ ref, name, description, openTodos }]`. A private department's row says only that its projects are hidden until it is named, except to its person's own agent on their personal board |
| `create_work_item` | `department: "platform:website"` files it there. An unknown project is refused, with the department's projects when it is not private and the caller may read it |
| `list_work_items`, `search_work_items` | `department` takes a ref. One that names no project the caller may read is refused, as on a create, and is never an empty list. Rows carry `project` (its ref) when there is one. A list naming one department also carries its `projects` |
| `get_work_item` | Carries `project` |
| `move_work_item_department` | A ref into the Todo's own department is open to whoever may change the Todo's labels. Description below |
| `edit_work_item` | Unchanged. It takes no department today |
| `calendar` | `board` in `args` of `op: "repeat"` takes a ref, for making, changing and listing repeats. A read names the project beside a Todo's board where it names the board |

## Token arithmetic

The ceiling is 4,960 (`mcp/__tests__/tool-manifest-budget.test.ts:11`), and the Pi wrapper is at
exactly 4,960 (`:386`). With the calendar tool the pinned totals are their own ceiling (`:402`). One
description changes, counted again on 2026-12-23 with the test's own tokenizer (js-tiktoken 1.0.21,
`o200k_base`) on the JSON string:

| | Text | Tokens |
|---|---|---|
| Now | Move a Todo to another department; includeSubtasks takes sub-tasks too. Operator chat only. | 21 |
| Then | Move a Todo to a department (operator chat only), or to department:project in its own. | 21 |

The clause about `includeSubtasks` goes because the parameter's name says it. The build re-measures
the whole manifest; if it is over, this wording gives way and the ceiling does not.

## Skill

`packages/hundredfold/template/skills/todo-handling/SKILL.md` gains the ref form in a few lines, and
`skills/calendar/SKILL.md` one line for `op: "repeat"`. `skills/calendar-scheduler/SKILL.md` says that a rule may name
a board or a project. A skill costs nothing until it is read.
