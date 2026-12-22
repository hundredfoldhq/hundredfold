---
name: management
description: Manage departments, agents, hierarchy, delegation, and Todo ownership
---

# Management Skill

Use this skill to hire, fire, promote, move, or inspect agents and departments. Use `list_employees`, `find_employees`, and `get_employee` before changing the org so decisions reflect the resolved hierarchy and active roster.

Agent persona files live under `$HUNDREDFOLD_HOME/org/<department>/<name>.yaml`; `$HUNDREDFOLD_HOME` defaults to `~/.hundredfold`. Department metadata lives beside them in `department.yaml`. There is no org-write MCP surface, so make narrow filesystem edits and validate YAML before finishing.

## Persona contract

Required agent fields:

- `name`: unique kebab-case id matching the filename.
- `displayName`: human-readable name.
- `department`: parent directory name.
- `rank`: executive, manager, senior, or employee (the lowest rank; the dashboard shows it as "Agent").
- `engine`: one of claude, codex, antigravity, grok, pi, hermes, opencode, musecode.
- `model`: optional engine-compatible model override.
- `persona`: focused role, expertise, boundaries, and reporting behavior.
- `reportsTo`: optional agent id for the explicit manager.

When `reportsTo` is omitted, the gateway infers a reporting chain from rank. Equal-rank agents never implicitly report to each other. Prefer an explicit manager, then the alphabetically first senior; omit the field when no suitable department lead exists.

```yaml
name: api-builder
displayName: API Builder
department: engineering
rank: employee
engine: claude
model: sonnet
reportsTo: engineering-lead
persona: |
  You build and test backend services. Escalate architecture decisions
  to your manager and report outcomes with command evidence.
```

## Operations

### Hire or create a department

Confirm the role, department, rank, engine, model, and persona. Create missing departments only with the user's agreement. Write the persona, verify that `get_employee` resolves it without warnings, and report the chosen manager.

### Scope a department

A department is open unless its `department.yaml` says otherwise: `scope: scoped` confines its agents to it and still lets everyone else read it and hold its Todos, and `scope: dedicated` also keeps everyone else from holding its Todos. Set it in the file (`docs/org.md` has the fields) or from the department panel. A scoped agent's sessions reach only their department through the hundredfold tools: its Todos, its members, sessions bound to it and its own Notes; `docs/org.md` lists the rest. A scoped agent must use the `claude` or `opencode` engine, nothing else (opencode needs OpenCode 2 2.0.32 or newer in server mode; `docs/org.md` has the rest), and cannot be a cron target. It may run on a remote host, where its sessions run in a synced copy of the department's directory and its own `remoteCwd` is its work area (`docs/org.md`). A change that would leave a Todo with a holder who may no longer hold it is refused and names them: reassign them first. A broken or deleted file keeps the last scope it loaded with, so open a department only by writing `scope: open`. Keep a scoped department's agents in `org/<department>/` with `department:` matching it, and move one by moving its file. A scoped session runs in a generated directory beside the instance home, not in it: it holds the department's `INSTRUCTIONS.md` (in `knowledge/departments/<department>/`) as its `CLAUDE.md`, plus a copy of each skill in the department's `skills` list and nothing else. Write the instructions there, list the skills it may use, and set `instructions: department+company` only if it should also read the company `CLAUDE.md`. Its state is `knowledge/departments/<department>/state.md`, kept through the note tools. Scoping is a guardrail in the gateway, not a sandbox: the agent's shell is not confined.

### Fire

Inspect the agent with `get_employee`, including direct reports and parent. Surface active Todos before removal. Reassign direct reports to the departing agent's manager, or remove their `reportsTo` when the departing agent reports to the root. Reassign or block active work as directed, then remove the persona and verify the roster.

### Promote, demote, or move

Update rank or department and reconsider `reportsTo`. A new manager should normally own otherwise unassigned department members. When moving an agent, decide separately whether their direct reports move or stay; update active Todo ownership if needed.

Manager personas need only compact operating direction: own decomposition and review, use `delegate_task` for tracked work or `spawn_session` for quick consultation, end the turn while children work, use `read_session` only after a callback or as a missed-callback fallback, and synthesize results for the layer above. The `delegation` skill owns the full protocol.

### Delegate and review

Use `delegate_task` when assignment should start immediately. Otherwise use `create_work_item` then `assign_work_item`: creation never carries an assignee, so authoring and assignment are always separate calls. Keep scheduled work in cron and multi-step work in child Todos, not a long delegation prompt. Review status through `list_work_items` or `search_work_items` (one sprint by default; `sprint: "all"` for every sprint); producers move finished work to in_review; the operator closes it, and the owner of an executing or blocked Todo closes finished in_review sub-Todos anywhere below it with a note, its own work included, and may close a duplicate or unneeded one below it from any open status, the note naming why. A root stays with the operator. The `todo-handling` skill owns status and comment rules.

## Guardrails

- Warn before deleting an agent, orphaning reports, or stranding active work.
- Reject duplicate agent ids and invalid report targets.
- Surface hierarchy cycles or cross-department warnings instead of hiding them.
- Preserve persona-specific expertise when adding manager responsibilities.
- Confirm the resulting agent, department, manager, and Todo ownership.
