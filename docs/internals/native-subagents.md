# Native subagents

Contributor notes. For how to use this, see [Engine subagents](../native-subagents.md).

Claude Code and opencode each ship a tool that starts a subagent inside the session: Claude Code's `Task` (listed as `Agent` in newer builds) and its `Workflow`, opencode's `subagent` (`task` on 1.x). What a subagent does has no Hundredfold session, no Todo and no cost of its own, and nobody can read, stop or answer it. Hundredfold switches these off by default, so an agent hands work to a colleague with `delegate_task` or `spawn_session`, which have an owner, a record and a cost.

| Engine | Setting (default `true`) | What Hundredfold does | Is an environment variable enough? |
|---|---|---|---|
| Claude Code | `engines.claude.disableSubagents` | adds `Agent`, `Task` and `Workflow` to the `--disallowedTools` it already passes | No. A flag is needed |
| opencode | `engines.opencode.disableSubagents` | sets `OPENCODE_CONFIG_CONTENT` to deny the `subagent` and `task` permissions | Yes, and nothing else is set |

Both are read each time a process is spawned, so an edit to `config.yaml` applies to the next one. A Claude Code process that is already running keeps the tools it started with. A running opencode server is replaced on its session's next turn when the setting changed. Set a switch to `false` to get today's behaviour back for that engine.

## Claude Code

The flag takes tool names, so one list covers the local PTY, the idle terminal PTY and a remote host (the arguments are the same; only the machine differs):

```
--disallowedTools AskUserQuestion ExitPlanMode Agent Task Workflow
```

`Agent` and `Task` are one tool under two names (2.1.346 lists it as `Task`; naming either removes it), so both are passed to cover older and newer builds. `Workflow` is a second way to spawn agents.

The environment variables do less than they look like they do (checked on 2.1.346, `claude -p --output-format stream-json`, which lists the session's tools in its first message):

- `CLAUDE_CODE_DISABLE_WORKFLOWS=1` removes `Workflow` only.
- `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1` empties the list of built-in agent definitions (`Explore`, `Plan`, `general-purpose`) but leaves the `Task` tool in place, so it does not stop an agent from spawning one.

The one-turn Claude Code launch that duplicates a session (a fork) is not covered: it sends a fixed "snapshot" prompt, is stopped once the copy exists, and the session's next turn starts through the normal spawn.

`ListAgents` and `SendMessage` stay: they address agents and sessions that already exist, and start none.

## opencode

```json
{"permission":{"subagent":"deny","task":"deny"}}
```

in `OPENCODE_CONFIG_CONTENT`. See [engines-opencode.md](engines-opencode.md#subagents-disablesubagents) for how it merges with the operator's own config, and for the one case it does not cover (an agent the operator defined with an explicit `allow`).

## What the agents are told

The shipped `CLAUDE.md` and the `delegation` skill tell agents to delegate with `delegate_task` or `spawn_session` and never with a native sub-agent (the `delegation` skill carries a table of what to use instead of each), and that extra hands come from another session of the agent's own role, even where a native sub-agent tool is still available or a skill asks for one. A skill that fans out through a subagent, such as a review skill that starts several reviewers at once, still loads, but its fan-out step has no tool to run on; the agent then does the passes itself or spawns sessions. Turn the switch off for an engine whose agents depend on that.
