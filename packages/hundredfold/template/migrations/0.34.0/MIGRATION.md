# Instance migration bundle: 0.33.3 → 0.34.0

<!-- BEGIN RELEASE RATIONALE -->
Instance doctrine gains a "Long sessions: self-compaction" section in `CLAUDE.md`, placed after "Delegation and ownership": how a session compacts itself with `compact_session` and a handoff, when to use it and when not to, what happens to delegation in flight, and how auto-compaction behaves: a Claude session is now compacted before its next turn once it reaches 400000 tokens of context unless `engines.claude.autoCompact` says otherwise, and so is a long session whose cache has gone cold (idle for an hour, at least 100000 tokens). The same section now says how a session moves itself to another engine, Claude profile or model through the same `compact_session` call (`engine`, `profile`, `model`), what it is carried over by, and how a refused target lists the valid ones. The reference docs (`architecture`, `connectors`, `cron`, `org`, `overview`, `self-modification`) are brought in line with the code, and five shipped skills get matching corrections.

An instance that already added its own self-compaction section by hand has the same heading as the stock section. Keep one copy: reconcile the wording into the existing section rather than appending a second. Treat a disagreement between the two as a conflict to review, not as new stock content.

Experiments and Workflows are removed. `CLAUDE.md`, the reference docs and the shipped skills drop them; `skills/experiments`, `skills/workflow` and `scripts/workflow-triggers/README.md` are removed, and the gateway retires the two skills on its next template sync. An instance that customised either skill keeps a backup under `.migration-backups/`; it should not restore them, because the tools they describe no longer exist.

The Todo model changes with them, and the docs and skills say so: the statuses `assigned` and `escalated` are gone, agents can no longer close, reopen or archive a Todo, approvals are gone (a decision that needs a person is a Todo stopped in `blocked` with a comment, and finished work is handed over in `in_review` with a summary), and comments are the record: an `@employee` mention wakes that employee on the Todo, a reply reaches the session whose comment it answers, and a comment that does neither wakes no one. An instance whose own `CLAUDE.md` tells employees to request approvals or to rely on Workflows should be reconciled to that model rather than keep the old wording; flag it as a conflict where its wording differs.

Shipped skills are rewritten from the template on every gateway start, so the `skills/` records here are informational; `CLAUDE.md` and `docs/` are never rewritten automatically and need this merge.

The board walk replaces the idle-capacity auto-start. `docs/company-doctrine.md`, `docs/org.md` and the `todo-handling` skill now say that work starts on a dispatch or when the board walk starts it from the backlog. `board-walk.md` is new. The gateway itself creates it at the first boot of this version when it is missing, converting any `gateway.idleCapacity` block into its prose. So the `board-walk.md` record here is informational: never create, overwrite or merge into an instance's existing `board-walk.md`. Its wording is the operator's, and it may have been converted from their old settings. When the walk runs is not in that file: the gateway also adds a `board-walk` cron job to `cron/jobs.json` (with `"action": "board-walk"`) at that boot, carrying over any `enabled`, `schedule` and `timezone` an earlier `board-walk.md` held and taking them out of its frontmatter. `docs/cron.md` and the `cron-manager` skill describe action jobs. Never add or remove that cron job as part of this migration, and never put the schedule keys back into `board-walk.md`.

The `no-auto-start` label is retired: `autoStart: false` on a Todo's dispatch config (`create_work_item { autoStart: false }`, `set_work_item_dispatch`, or the Auto-start switch on the Todo's page) is the only per-Todo auto-start opt-out, and the `todo-handling` skill says so. The gateway carries the data itself: at boot it sets `autoStart: false` on every Todo still carrying the label, removes the label from them and deletes it. Instance-owned text is not covered by that. An instance whose own `CLAUDE.md`, `AGENTS.md`, docs, Notes, personas, local skills or cron prompts tell employees to add the `no-auto-start` label should be reconciled to `autoStart: false`; flag it as a conflict where its wording differs.

Sprints are new. The `todo-handling` skill gains one line on the `sprint` filter on `list_work_items` and the `sprint` field on `create_work_item` and `edit_work_item`; like every shipped skill it is rewritten from the template, so that record is informational. Nothing in an instance's own files has to change for sprints: the gateway creates the `sprints` and `work_item_sprints` tables at boot, every existing Todo starts in no sprint, and the board looks as it did until the operator creates one.

Todos can carry a start date. The `todo-handling` skill gains a paragraph on `startAt` on `create_work_item` and `edit_work_item`, the date before which nothing starts a Todo; like every shipped skill it is rewritten from the template, so that record is informational. Nothing in an instance's own files has to change: the gateway creates the `work_item_start_dates` table at boot, every existing Todo starts with no start date, and the Todo Dispatcher and the board walk hold a Todo to its start date in code. The walk's own prompt, which the gateway writes, tells the model to leave such a Todo as gated; never add a start-date rule to an instance's `board-walk.md` as part of this migration.

A Todo's dispatch can be scheduled for a time. `dispatch_work_item` takes an optional `at`, and `POST /api/work-items/:id/dispatch` an optional `{ at }`, which write the Todo's start date and an arm instead of starting now; the Dispatcher starts when the time comes. Nothing in an instance's own files has to change: the gateway creates the `work_item_dispatch_schedules` table at boot, no Todo starts armed, and the Dispatch button and `dispatch_work_item` without `at` behave as before, apart from one case: pressing Dispatch on an armed Todo starts it now and clears its start date. No skill or doc in an instance has to be edited for this.

Employees can run on their own Claude Code profile. `docs/org.md` gains a `claudeConfigDir` row in the employee fields table and a "Claude profiles" section: how to sign a profile in and set the field, the signed-in check, what goes to that profile's account, and how its limits are kept apart. Merge that into the instance's `docs/org.md`. Nothing else in an instance has to change. With no `claudeConfigDir` on any employee, every session runs on the gateway's own profile exactly as before, and the gateway keeps the default account's state files and keys as they are. To opt in, sign the profile in once on the gateway's machine (`CLAUDE_CONFIG_DIR=<dir> claude`, then `/login`) and set `claudeConfigDir: <dir>` on the employee's YAML, written exactly as signed in. Be clear about what that sends: an employee on a profile sends everything its sessions load, the company `CLAUDE.md`, skills and `knowledge/state.md` included, to that profile's account, because a profile is independent of department scope.

Departments can carry a scope. `docs/org.md` documents the new `department.yaml` keys (`scope`, `workdirs`, `skills`, `sharedNotes`, `instructions`) and what a scope does in this release: assignment never moves a Todo into or out of a scoped or dedicated department, a sub-task shares its root's department across that boundary, an employee whose directory and `department` field disagree about a scoped department is refused at load, and a refused or deleted `department.yaml` keeps the department's last scope. `docs/org.md` is never rewritten automatically, so merge its Departments section by heading into the instance's own copy; the `management` skill gains a matching "Scope a department" section, which is informational because shipped skills are rewritten from the template. The gateway does the rest at boot: it creates the `department_scopes` table in the Todo database, and records a department's scope the first time its `department.yaml` loads. Earlier templates described a `department.yaml` that nothing read, so an instance may already hold one. Validate every `org/*/department.yaml` as YAML before restarting (a description with an unquoted colon does not parse, and a `name` must be the directory's); a file the parser refuses leaves its department open, with the refusal in the log and on the department panel, unless its own text has a `scope:` key with a value other than `open` (a typo included) or the file cannot be read at all, in which case the department is held dedicated until the file loads. An instance with no `department.yaml` that sets a scope needs nothing else, because every department stays `open` and nothing about assignment, sub-tasks or employee loading changes. To opt in, write `scope: scoped` or `scope: dedicated` in `org/<department>/department.yaml` and keep that department's employees in `org/<department>/` with a matching `department:` field. The department panel and `PATCH /api/departments/:slug` can set a scope too (next paragraph).

Scoped employees are enforced in this release. An employee in a `scoped` or `dedicated` department is confined to it through the hundredfold tools: its sessions are bound to the department when they are created, and the gateway holds every request they make to that department's Todos, members, bound sessions and its own Notes under `knowledge/departments/<slug>/`, and refuses cron, cost, connectors, configuration, global search, the skills API and live sockets. Who may hold a Todo is enforced too: a scoped employee holds only its own department's Todos, and only members hold a `dedicated` department's. `docs/org.md`'s Departments section is rewritten to say so (who holds a Todo, the refusals that name stranded holders, what a scoped employee can reach, and that this is a guardrail on the tools rather than a sandbox); merge it by heading into the instance's copy, and reconcile `docs/company-doctrine.md`'s "One Interface (MCP)" section, which gains a paragraph on it. The `todo-handling`, `delegation` and `management` skills gain matching text; those records are informational because shipped skills are rewritten from the template. The gateway adds a `scope_department` column to the sessions table at boot. An instance with no `department.yaml` that sets a scope needs nothing else: no session is bound and every route answers as before. An instance that already set a scope by hand in this release's earlier form, or that opts in now, should check before restarting or scoping: each employee of a scoped or dedicated department must use the `claude` engine (the scan refuses it otherwise, and says why; a remote one is covered below), no `cron/jobs.json` job may target one, and no Todo should be held across the boundary (the org scan logs any such holding, and nothing starts on it; the API refuses a scope change that would create one, naming the holders). A session that existed before its employee's department was scoped has no binding and is refused until a new session is started. Scoped sessions no longer load the instance's `CLAUDE.md`, skills or `knowledge/state.md` (next paragraph), so an instance whose own `CLAUDE.md` tells every session to read `knowledge/state.md` through the tools should expect scoped sessions to be refused it. To opt in, set `scope: scoped` or `scope: dedicated` in `org/<department>/department.yaml` or from the department panel.

A scoped session now loads only its department's context. It runs in a generated directory, `<parent of the instance home>/.hundredfold-departments/.instances/<instance>/<slug>/` (`~/.hundredfold-departments/.instances/.hundredfold/<slug>/` for `~/.hundredfold`), outside the instance home, holding a `CLAUDE.md` built from `knowledge/departments/<slug>/INSTRUCTIONS.md` and a copy of each skill in the department's `skills` list. The company `CLAUDE.md` is added to it only when the department sets `instructions: department+company`, and the department's own `CLAUDE.md` always ends with a fixed paragraph saying the session is scoped, uses the hundredfold tools for company state, does not read the instance home with its shell and keeps its state in `knowledge/departments/<slug>/state.md`. The gateway creates and syncs the directory by itself at boot and before every scoped session; it asks nothing of the instance, and it never deletes the directory when a department is opened. Each instance keeps its stage directories in a root of its own, named for its home, so two instances under the same parent directory (for example `~/.hundredfold` and `~/.hundredfold-staging`) can scope departments with the same slug without sharing one. A stage directory an earlier build of this release made at `<parent>/.hundredfold-departments/<slug>/` is moved to the new path once, with its Claude transcripts and its inode, the first time the gateway prepares it; nothing for you to do. If two instances under one parent both had such a directory for the same department, the first to prepare takes it and its transcripts (the project key holds both instances' sessions), and the other generates its own. A department's Notes and state are `knowledge/departments/<slug>/`: write the department's instructions in `INSTRUCTIONS.md` there (a scoped session can also write into that folder, but not `INSTRUCTIONS.md`: only you write it), and the department's `state.md` is created by its first note write. A listed skill that contains a symlink is refused: it is left out of the copies, shown as a warning on the department panel and refused in a Todo's `skills`, so replace the link with a copy of the file. The skill list also limits the `skills` a Todo in the department can request; a Todo that already names skills the department does not allow is dispatched without them, and fails at dispatch with the reason when none of them is allowed. `docs/org.md`'s Departments section gains "What a scoped session loads" and the state-file text, and `docs/company-doctrine.md`, and the `todo-handling` and `management` skills, a sentence each; merge `docs/org.md` and `docs/company-doctrine.md` by heading into the instance's copies, and treat the skill records as informational because shipped skills are rewritten from the template. An instance with no scoped department needs nothing else. An instance with one should, before restarting, write the department's `INSTRUCTIONS.md` and list the skills its sessions need in `skills` (a scoped session has no company skills otherwise), and move anything its sessions used to read from the company `CLAUDE.md` into either. A session that was running before the upgrade keeps its old transcript under the instance home, so start a new one. To opt in, set `scope: scoped` or `scope: dedicated` in `org/<department>/department.yaml`, then fill `skills` and `instructions`.

Scoped employees can run on remote hosts. A scoped employee with a `remoteHost` was refused; it now runs on that host in `<remote.root>/.hundredfold-departments/<slug>/` (not keyed by instance, so two instances that use one host need different `remote.root` values), a copy of the department's stage directory that the gateway syncs there, file by file, before every scoped session starts, and its own `remoteCwd` becomes its work area, named in the session's prompt. Its instance home on the host links nothing from the mounted instance home, and no `CLAUDE.md` is linked into any directory for it; unscoped remote employees are staged exactly as before. `docs/org.md`'s Departments section gains an "On a remote host" paragraph, and the "Files" line, the scoped-employee rules and the refusal list change with it; merge them by heading into the instance's copy. The `management` skill's sentence changes too; that record is informational, because shipped skills are rewritten from the template. The gateway does everything else by itself: it creates `<remote.root>/.hundredfold-departments/` on a host the first time a scoped member runs there, and nothing in the registry changes. An instance with no scoped employee on a remote host needs nothing. Before giving a scoped employee a `remoteHost`, check that its `remoteCwd` sits under `remote.root` and is not, does not contain and does not lie inside `<remote.root>/.hundredfold-departments` or `remote.mount`, and that `remote.mount` does not overlap `<remote.root>/.hundredfold-departments` (the scan refuses the employee otherwise, and says why), and keep the work area clear of the host's `~/.hundredfold-remote-stage` (a spawn is refused otherwise). Check too that no remote employee, scoped or not, has a `remoteCwd` inside `<remote.root>/.hundredfold-departments` (the scan refuses it now), and that the host's Claude Code is 2.1.288 or later (`claude --version`), since a scoped session uses its `claudeMdExcludes` setting to skip the instructions above its stage directory (the spawn is refused otherwise; update Claude Code there). Local scoped sessions now skip the instructions above their stage directory too (`~/CLAUDE.md`, for one), through the same setting, and a scoped turn is refused when the gateway's Claude Code is older than 2.1.288: update Claude Code before restarting if a department is scoped. An employee that ran unscoped on the host before its department was scoped has a `CLAUDE.md` link to the mounted instance home left in its `remoteCwd`; the scoped session does not read it from there, but remove it. The session's shell on the host can still reach the mounted instance home: this is the same guardrail as locally, not a sandbox.

Limits, auto-dispatch and fallback are now judged per Claude account: the gateway's own profile, each local named profile and each remote host's login. `docs/org.md` gains a "Claude accounts" section (account keys, the Limits page per account, the board walk per account, and fallback chains declared under `engines.claude.accounts`) and an updated "Limits" paragraph under "Claude profiles"; `docs/architecture.md` gains an "Accounts" section. Merge both into the instance's docs. The shipped `board-walk.md` Dispatch section now states every rule per account: the allowance thresholds, "hold, never guess", the concurrency rule and one start per tick, each for each account, plus the one probing start for an account with no live reading and the unrouted-Todo limit. The instance's own `board-walk.md` is still never created, overwritten or merged automatically: reconcile its Dispatch prose to the per-account wording by hand, keep the operator's own numbers and rules, and flag any wording that differs from the stock text as a conflict for the operator rather than replacing it. Until it is reconciled the walk still runs; the gateway refuses a start on an exhausted account in code either way. The gateway does the rest by itself at boot: per-account limit state goes in new files beside the existing ones (a usage history per account under `tmp/engine-limits/`, per-account records inside `tmp/engine-health.json` and `tmp/claude-usage.json`, and `priorFiveHourByAccount` in `state/board-walk.json`); the default account keeps its files and keys. An instance with no `claudeConfigDir`, no remote Claude employee and no `engines.claude.accounts` needs nothing else: its Limits page, usage card and board walk answer exactly as before. A remote Claude employee's limit is now its own login's rather than the default account's. To opt in to per-account fallback, declare each profile under `engines.claude.accounts.<name>` with its `configDir` and an optional `fallback` chain; naming `claude:<name>` in `engines.claude.fallback` moves the default account's sessions, company context included, onto that account when the default is limited.

The "Claude accounts" section of `docs/org.md` also says what happens when a substitute is limited too: the session moves on along the chain, but when the first limit's window ends it still goes back to the engine, account, thread and model it had before the first swap, engine chains included. Merge it with the rest of that section; nothing else changes on upgrade.

Departments can be archived. `docs/org.md`'s "Todo departments" section gains a paragraph on what an archived department refuses and what it keeps; merge it by heading into the instance's copy. The gateway creates the `department_archives` table in the Todo database at boot, and nothing else changes until a department is archived. `list_departments` and `GET /api/departments` leave archived departments out unless `includeArchived` asks for them.
Moving a Todo to another department has a tool. `docs/org.md`'s "Todo departments" section gains a "Moving Todos to another department" paragraph on `move_work_item_department` (operator's chat only, `includeSubtasks`, what the answer reports, and that a Todo's ID keeps its prefix); merge it by heading into the instance's copy. The `todo-handling` skill gains a sentence on it; that record is informational because shipped skills are rewritten from the template. Nothing else changes on upgrade: no table, config or file is touched.
Muse Code is a new engine. `docs/org.md`, `docs/overview.md`, `docs/architecture.md` and `docs/cron.md` add `musecode` to their lists of engine values, and the `management`, `cron-manager` and `self-heal` skills say the same; the skill records are informational because shipped skills are rewritten from the template. Merge each of the four docs' one-line change by value into the instance's copy. Nothing else in an instance has to change: with no `engines.musecode` block and no `muse` binary the engine is simply unavailable, and no employee, cron job or session is moved to it. To opt in, install Muse Code, sign in with `muse login` or set `META_API_KEY` in the gateway's environment, then set `engine: musecode` on an employee.
Board hooks are new: a `hooks:` block in `config.yaml` can react to Todo events (created, moved, assigned, delegated, dispatched, commented) by starting an employee session, running a command or posting a connector message, and the dashboard's Hooks page lists them with their run log. The gateway creates the `board_hook_runs` table in the Todo database at boot; nothing fires until `config.yaml` has a `hooks:` block, so an instance without one needs nothing else.
Employees can be granted `closeTodos`. `docs/org.md` gains a `closeTodos` row in the employee fields table and a "Closing Todos" section; merge them by heading into the instance's copy. The section also says that a granted employee, in a web chat the operator opened with it and on a turn the operator's own message started, may close a Todo in review with `asOperator: true`; the `todo-handling` skill says the same, and its record is informational because shipped skills are rewritten from the template. Nothing else changes on upgrade: no employee holds the grant until the operator writes `closeTodos: true` into its YAML, and the company's own rule that only the operator closes Todos needs amending only once one does.
Freebuff is removed. The engine, its terminal driver, tests, config block, settings panel, docs and template references are gone. `engines.freebuff` left in an instance's `config.yaml` is ignored with a one-line warning — delete the block. An employee, cron job or fallback link that still names `freebuff` fails with an actionable error instead of running: set one of `claude`, `codex`, `antigravity`, `grok`, `pi`, `hermes`, `opencode` or `musecode` on it. Sessions already on `freebuff` still list and render; start them on a supported engine to continue. Uninstalling the `freebuff` CLI from a host and deleting its config are the operator's own clean-up, not part of this release.
The operator's coordinator chat can no longer close a Todo with `asOperator: true` on a turn it did not start from the operator's own message. `docs/org.md` (the "Closing Todos" section gains a closing paragraph) and the `todo-handling` skill say that a send from another session, a delegation brief or a sub-task's report landing in the coordinator chat is refused, and that after a callback the coordinator asks the operator to close the Todo. An instance whose own operating rules tell the coordinator to close a Todo once a sub-task reports back needs that rule amended to ask instead; nothing else changes on upgrade.
The owner of an executing or blocked Todo can close a duplicate or unneeded Todo below it from any open status and set its dispatch config. `docs/org.md` (the ancestor owner paragraph and its bullets in "Closing Todos"), the `todo-handling` and `management` skills and `CLAUDE.md` say so: the close needs a `note` giving the reason (for a duplicate, the Todo that carries the work), and is recorded as closed without review. Merge `docs/org.md` and `CLAUDE.md` by heading into the instance's copies; the skill records are informational because shipped skills are rewritten from the template. Nothing else is needed.
A new top-level Todo that names no sprint now joins the active sprint, unless `gateway.todoDefaultSprint: false` is set in `config.yaml`. `docs/org.md` gains a "New Todos and the active sprint" section (merge it by heading into the instance's copy) and the `todo-handling` skill's sprint line says how to opt out (`sprint: null` or `none`); the skill is rewritten from the template, so that record is informational. Nothing in an instance's own files has to change, and no existing Todo moves.
The product is renamed Hundredfold and its codename changes with it, so the shipped doctrine, docs and skills now say Hundredfold, name the home `~/.hundredfold` and the variables `HUNDREDFOLD_*`, and name the built-in tools `mcp__hundredfold__*`. None of that is a change to apply to an installed instance by merging. The first command or start of this version moves an instance's home to its new name (the old path stays as a link, and the conversations, department stage directories, registry entry and snapshots follow it), and variables set under the old prefix are still read, with a warning. What does not move by itself is the name the instance's built-in MCP server is registered under, and the instance's own files that name its tools: those change when its operator runs `hundredfold doctor --rename --apply` (stop the gateway first), which rewrites them together and records the new registered name. Until then the instance's tools keep the name they were registered under, so when merging this release's `CLAUDE.md` and `docs/` keep the tool names the instance's own files already use (`hundredfold doctor` says which name is registered) and reconcile only the wording that is not a name. Shipped skills are rewritten from the template on every start and read the registered name from the instance, so they are informational here. `{{portalName}}` is unchanged: an instance with no `portal.portalName` is still materialized under the portal name it has always had (the default given below), because its sessions, Todos and org root are filed under that name.
A blocked Todo's reason is now a comment: the `todo-handling` skill says to comment what is needed, from whom and the recommendation, tagging the person it waits on (the Todo's person responsible, else `@operator`), then move the Todo to `blocked` with no note; the gateway refuses a note on that move, an agent's move without a recent comment of its own, and an agent's blocker that does not tag that person. The skill record is informational because shipped skills are rewritten from the template. Nothing in an instance has to change; existing blocked reasons are kept. An instance whose own `CLAUDE.md`, docs or personas tell employees to put the blocker in the status note should be reconciled to comment first, then status.
An agent's Todo list and search now read the running sprint by default: `list_work_items` and `search_work_items` return the Todos in the sprint the gateway has running (every sprint when none is running) and say so in a `sprintScope` field. `sprint` takes a name, an id, `active`, `none`, a list of those, or `all`. `docs/org.md` gains a "What an agent's Todo list and search read" section (merge it by heading into the instance's copy), and the `todo-handling` and `management` skills tell agents to pass `sprint: "all"` before deciding a Todo is not already tracked; the skill records are informational because shipped skills are rewritten from the template. An instance whose own `CLAUDE.md`, docs, personas or cron prompts tell employees to list or search Todos to check for duplicates or to report on every Todo should add `sprint: "all"` to those calls. `all` is now reserved as a sprint name, like `active` and `none`: an instance with a sprint already named `all` should rename it (the sprint's own name edit, by id), because its name now means every sprint in the sprint filter, the web board's included, and the sprint stays reachable by its id. Nothing else changes on upgrade, and the web app's own filter is unchanged.

Agents are pointed at Hundredfold delegation, not at the engines' native sub-agents, which are now off by default. `CLAUDE.md`'s "Company contracts" bullet on delegation says so (`engines.claude.disableSubagents`, `engines.opencode.disableSubagents`): delegate with `delegate_task` or `spawn_session`, never with Claude Code's Agent and Task tools, OpenCode's task tool or Explore, and still do so if one of them is available or a skill says to fan out with it; merge that one bullet into the instance's copy. The `delegation` skill's opening paragraph and a new "Instead of a native sub-agent" table say the same; the skill record is informational because shipped skills are rewritten from the template on every gateway start.


The calendar's scheduler adds a shipped skill, `skills/calendar-scheduler` (listed in `CLAUDE.md` and `docs/skills.md`), which only the gateway's scheduler runs use. `calendar.md` is the template a user's own `calendar/<owner>.md` is seeded from when they turn their calendar on: its record is informational, so never create it in the instance or merge it into a user's file.

The calendar is new and on by default: it shows in the app after the upgrade, and nothing is placed or planned until somebody turns on their own. Each person who does, a board member included, gets hourly AI runs on this instance's account, up to 30 a day each (`calendar.maxRunsPerUserPerDay`), and with no limit on what they cost in a month unless the operator sets one (`calendar.runs.monthlyUsdPerUser`; an instance that set none had a limit of 10 US dollars before this version). `calendar.enabled: false` in `config.yaml` takes it away for everyone. Employees can read and change calendars. Unless it is off, the tools gain `calendar`, and its shipped skill, `skills/calendar`, says what each op takes; `CLAUDE.md` and `docs/skills.md` list the skill, so merge that one line into each of the instance's copies. The skill record is informational because shipped skills are rewritten from the template. With the calendar off the tools are unchanged.

A cron job may say `"todo": false` to keep no Todo for its runs, and a repeating Todo on a calendar may start its employee on each Todo it makes. `docs/cron.md` (the `todo` field, why a person's own employee cannot be named on a job, and the repeating Todos the Cron list now shows), `skills/cron-manager` and `skills/calendar` say so: merge the `docs/cron.md` text by heading into the instance's copy. The `skills/calendar` text also now says that a change to a repeat that starts its employee moves its time, employee and switch onto the Todos already made that have not been started, and starts nobody at that moment: merge it into the instance's copy by heading. Nothing in an instance's own files has to change: no existing cron job gains the field and keeps its Todo, a repeating Todo made before this starts nobody, and the gateway adds no table for it. A job in `cron/jobs.json` whose `todo` is neither `true` nor `false` is skipped, with the reason in the log, and the other jobs run.
<!-- END RELEASE RATIONALE -->

This file is generated. The manifest is authoritative; each record below appears exactly once.
Each record names only inputs that ship in this bundle or exist in the instance: the base payload under `files/base/` is the generic template before this release, the target payload under `files/target/` is the template after it, both relative to this bundle directory, and the current user-owned file is the instance path shown on the record.
Materialize those payloads before comparing: in `.md`, `.yaml` and `.yml` files replace `{{portalName}}` with the instance's `portal.portalName` from `config.yaml` (default `Jinn`) and `{{portalSlug}}` with that name lowercased with runs of whitespace replaced by single hyphens, and leave every other file byte-for-byte unchanged.
Then three-way merge the materialized base, the current instance file and the materialized target; preserve user customizations, record unresolved placeholders as conflicts, and never delete user content without explicit review and a snapshot.
Merge Markdown by heading. When the target adds a section whose heading the instance file already has, reconcile it into that existing section and record a conflict where the wording differs; never append a second section with the same heading.

## `CLAUDE.md`

- Operation: `modify`
- Base payload: `files/base/CLAUDE.md`
- Target payload: `files/target/CLAUDE.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `CLAUDE.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `board-walk.md`

- Operation: `add`
- Base payload: none (file did not exist)
- Target payload: `files/target/board-walk.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `board-walk.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `calendar.md`

- Operation: `add`
- Base payload: none (file did not exist)
- Target payload: `files/target/calendar.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `calendar.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/architecture.md`

- Operation: `modify`
- Base payload: `files/base/docs/architecture.md`
- Target payload: `files/target/docs/architecture.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/architecture.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/company-doctrine.md`

- Operation: `modify`
- Base payload: `files/base/docs/company-doctrine.md`
- Target payload: `files/target/docs/company-doctrine.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/company-doctrine.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/connectors.md`

- Operation: `modify`
- Base payload: `files/base/docs/connectors.md`
- Target payload: `files/target/docs/connectors.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/connectors.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/cron.md`

- Operation: `modify`
- Base payload: `files/base/docs/cron.md`
- Target payload: `files/target/docs/cron.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/cron.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/mcp.md`

- Operation: `modify`
- Base payload: `files/base/docs/mcp.md`
- Target payload: `files/target/docs/mcp.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/mcp.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/org.md`

- Operation: `modify`
- Base payload: `files/base/docs/org.md`
- Target payload: `files/target/docs/org.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/org.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/overview.md`

- Operation: `modify`
- Base payload: `files/base/docs/overview.md`
- Target payload: `files/target/docs/overview.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/overview.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/self-modification.md`

- Operation: `modify`
- Base payload: `files/base/docs/self-modification.md`
- Target payload: `files/target/docs/self-modification.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/self-modification.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/skills.md`

- Operation: `modify`
- Base payload: `files/base/docs/skills.md`
- Target payload: `files/target/docs/skills.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/skills.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `scripts/workflow-triggers/README.md`

- Operation: `remove`
- Base payload: `files/base/scripts/workflow-triggers/README.md`
- Target payload: none (file is removed from stock)
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `scripts/workflow-triggers/README.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/calendar-scheduler/SKILL.md`

- Operation: `add`
- Base payload: none (file did not exist)
- Target payload: `files/target/skills/calendar-scheduler/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/calendar-scheduler/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/calendar/SKILL.md`

- Operation: `add`
- Base payload: none (file did not exist)
- Target payload: `files/target/skills/calendar/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/calendar/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/cron-manager/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/cron-manager/SKILL.md`
- Target payload: `files/target/skills/cron-manager/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/cron-manager/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/delegation/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/delegation/SKILL.md`
- Target payload: `files/target/skills/delegation/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/delegation/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/experiments/SKILL.md`

- Operation: `remove`
- Base payload: `files/base/skills/experiments/SKILL.md`
- Target payload: none (file is removed from stock)
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/experiments/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/find-and-install/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/find-and-install/SKILL.md`
- Target payload: `files/target/skills/find-and-install/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/find-and-install/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/management/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/management/SKILL.md`
- Target payload: `files/target/skills/management/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/management/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/onboarding/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/onboarding/SKILL.md`
- Target payload: `files/target/skills/onboarding/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/onboarding/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/self-heal/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/self-heal/SKILL.md`
- Target payload: `files/target/skills/self-heal/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/self-heal/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/skill-creator/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/skill-creator/SKILL.md`
- Target payload: `files/target/skills/skill-creator/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/skill-creator/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/sync/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/sync/SKILL.md`
- Target payload: `files/target/skills/sync/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/sync/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/todo-handling/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/todo-handling/SKILL.md`
- Target payload: `files/target/skills/todo-handling/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/todo-handling/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/workflow/SKILL.md`

- Operation: `remove`
- Base payload: `files/base/skills/workflow/SKILL.md`
- Target payload: none (file is removed from stock)
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/workflow/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.
