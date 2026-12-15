---
name: delegation
description: Delegate tracked work and coordinate child sessions through Hundredfold's chain of command
---

# Delegation Skill

Use this skill when another employee or engine is a better fit for a bounded piece of work, or when you want extra hands. Delegate through Hundredfold: across roles to the fitting employee, and inside your own role by spawning another session of your own employee. Do not use the engine's native sub-agents (Claude Code's Agent and Task tools, OpenCode's task tool, Explore and similar): they are switched off by default (`engines.claude.disableSubagents`, `engines.opencode.disableSubagents`), and work they did would have no session, Todo or cost of its own. Prefer the chain of command for multi-layer work, while keeping every brief and stop condition explicit.

## Instead of a native sub-agent

If a prompt, skill or habit says to launch a sub-agent, Task or Explore agent, do the Hundredfold equivalent:

| You would have used | Use instead |
|---|---|
| A sub-agent for a bounded job that needs an owner, status or review | `delegate_task` to the fitting employee |
| A sub-agent for a quick question, a second opinion or a parallel slice | `spawn_session` (your own employee for same-role help, or a colleague) |
| Several sub-agents fanned out in parallel | One `delegate_task` or `spawn_session` per slice, each with its own brief and stop condition, then end your turn and handle each callback |
| Explore or a search agent | Search and read the code yourself with Grep, Glob and Read; delegate only if the investigation is a separate piece of work |

Skills that describe fanning out through a native sub-agent (a review skill, for example) still apply: run the steps yourself, or spawn Hundredfold sessions for the independent parts, and report which you did.

## Choose the target

1. Use `list_employees` for the roster, `find_employees` to filter by department/rank/engine, and `get_employee` to inspect persona, manager, and direct reports.
   A department-scoped session sees only its own department's members and can delegate, spawn and dispatch only to them; it may always reply to the session that asked it for work. Anyone delegating into a `dedicated` department must pick one of its members.
2. Select by role and persona fit, not novelty or a desire to spread work around. One employee can have several parallel sessions.
3. Delegate through the relevant manager when they should own decomposition and review. Direct delegation remains valid when it is the clearest route, but the IC's manager is notified so they retain visibility.

## Tracked work versus a quick session

Use `delegate_task` for company work that needs ownership, status, review, or a durable record. One call uses or mints the Todo, starts the child session, and links them:

```json
{
  "employee": "a-builder",
  "title": "Implement parser validation",
  "task": "Implement the specified validation. Acceptance: focused tests fail before the change, then the focused and full suites pass. Report changed files and command evidence.",
  "effortLevel": "medium",
  "idempotencyKey": "parser-validation-v1"
}
```

- Pass `workItemId` when an existing Todo already tracks the outcome.
- Use one stable `idempotencyKey` for retrying the same delegation. If a spawn fails after the Todo is minted, preserve and report the returned work-item id; do not blindly create another delegation.
- To run the delegate on a declared Claude account instead of its employee's own login, pass `engine: "claude:<name>"` (an account under `engines.claude.accounts`). It is chosen at creation only, and refused for a remote employee or from a department-scoped session. `spawn_session` takes the same value.
- If you pass `attachments`, every entry must be a managed file ID returned by `list_files` — never workspace or absolute paths. Missing or stale managed file IDs are rejected before Hundredfold creates the Todo or child session. Attach only files the child genuinely needs.

Use `spawn_session` for a quick, untracked question or short consultation:

```json
{
  "employee": "a-reviewer",
  "prompt": "Review this schema choice and return the top two concrete risks. Do not modify files."
}
```

If the work is scheduled, use a cron job; if it is a multi-phase procedure, split it into child Todos instead of carrying the whole process in one delegation prompt.

## The child-session protocol

1. After `delegate_task` or `spawn_session`, tell your parent/user what was delegated and to whom.
2. END YOUR TURN. The child's reply wakes the parent session; never poll in a loop.
3. On a callback, use `read_session` for the latest bounded slice when the reply is not already present. If a callback appears missed, use `list_sessions` with `scope: "children"` once, then read the relevant session.
4. Use `send_to_session` for precise feedback or a follow-up. End the turn again while the child works.
5. Use `stop_session` only for a descendant that should cease, running or idle; stopping preserves its record and a later follow-up can resume it.

For long evidence, ask the child to write a report or artifact and summarize it. Do not pull an unbounded transcript into the parent context.

## Brief quality and review

Every delegation brief should state:

- the concrete outcome and why it matters;
- relevant files, references, constraints, and authority boundaries;
- acceptance criteria and required evidence;
- whether changes are allowed or the task is read-only;
- the effort level, deadline/budget, and explicit stop condition.

Review at the risk-appropriate level: a light check for simple lookups, a normal review for routine implementation, and a thorough one for architecture, security, breaking, or irreversible work. Non-trivial work uses at least two independent reviewers who did not produce it. Do not forward raw employee output without checking it at the chosen level.

Managers and the COO should orchestrate, not implement, when the task benefits from delegation; direct implementation remains valid for small organizations or tiny tasks.

Use bounded feedback loops: low effort up to 4 rounds, medium up to 8, high up to 12. If an engine exposes a native goal loop, bind it to the same stop condition, budget, and escalation path. When the cap is reached, stop and escalate with the Todo id, child session id, what passed, what failed, and the decision needed.

## External and operator boundaries

Default questions and decisions to the manager/COO. Escalate to the operator for money, irreversible actions, public communication, legal/security decisions, or an explicit manager escalation. A terminal instruction such as "finish" increases persistence toward the stated outcome; it does not expand authority.
