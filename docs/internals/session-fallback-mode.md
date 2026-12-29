# Per-session fallback mode

Contributor notes. For how to use this, see [Fallback for one chat](../session-fallback-mode.md).

When a session's model hits a usage limit, Hundredfold can either switch the turn to a fallback engine or Claude account (set in `engines.<name>.fallback`), or park the session and retry it when the limit resets. The fallback mode chooses between the two for one session.

## The three modes

| Mode | At a usage limit | Children it creates |
|---|---|---|
| `fallback` | Switches to the configured fallback, as before this setting existed. | Get `auto-resume`. |
| `fallback-children` | As `fallback`. | Get `fallback-children`, so the setting passes down a whole tree. |
| `auto-resume` | Never switches model. The session waits and retries when the limit resets. | Get `auto-resume`. |

A session with no mode of its own follows the config default (below), which is `fallback`. Sessions that existed before this setting have no mode, so they behave as they always did.

## What `auto-resume` changes

- The turn is never handed to a substitute engine or account. It takes the same wait-and-retry path a board-walk turn does.
- A new session does not start on a fallback engine because its preferred engine is out of allowance. It starts where it prefers and waits.
- A stand-in from before (a substitute that was already running) is reverted at the next turn start. Changing the mode of a session does not move its engine by itself; the revert happens when its next turn begins.

opencode no longer falls back between models by itself: model and provider hops are gateway [fallback chains](fallback-chains.md), and an `auto-resume` session never moves along one. An opencode fallback plugin an operator installed is not under the gateway's control (it would switch models inside the engine even for an `auto-resume` session), so `hundredfold doctor`, the gateway's start-up log and `/api/engines` report it; see [opencode internal fallback is removed](fallback-chains.md#opencode-internal-fallback-is-removed).

## Where the mode comes from

The mode is stored on the session row when the session is created, and can be changed afterwards.

1. **Explicit.** `fallbackMode` on `POST /api/sessions`, on `POST /api/delegations`, or on the `spawn_session` / `delegate_task` MCP tools.
2. **Inherited.** A session created with a parent session (a spawn or a delegation by another session) gets `fallback-children` if its parent's mode is `fallback-children`, and `auto-resume` otherwise. The parent's mode is its own, or the config default when it has none.
3. **Root.** A session with no parent stores no mode and follows the config default.
4. **Changed later.** `PUT` or `PATCH /api/sessions/:id` with `{ "fallbackMode": "<mode>" }`. It can be sent alone, and takes effect from the next usage limit, including one that arrives in a turn already running. `{ "fallbackMode": null }` clears the session's own mode, so it follows the config default again (`modeSource: "default"`). Create requests refuse `null`: leaving the field out already means the default.

**By default, the children of a `fallback` session stop falling back.** They get `auto-resume`, so only the root of a tree switches model. To restore tree-wide fallback for sessions that do not choose otherwise, set the default to `fallback-children`:

```yaml
sessions:
  fallbackMode: fallback-children   # fallback (default) | fallback-children | auto-resume
```

## What the API reports

`GET /api/sessions/:id` (the single session only, not the list) carries a `fallback` object, and so does the response to `PUT` / `PATCH`:

```json
{
  "mode": "fallback",
  "modeSource": "default",
  "target": { "engine": "codex", "model": "gpt-5.6-sol", "label": "gpt-5.6-sol" },
  "targetSource": "config",
  "allowedEngines": ["claude", "codex"]
}
```

- `modeSource` is `session` when the session has its own mode and `default` when it follows `sessions.fallbackMode`.
- `targetSource` is `session` when `target` is the session's own chosen fallback (see below) and `config` when it comes from the chains. `allowedEngines` lists the installed engines the session may choose as its own fallback: the same filters the substitute walk applies.
- `target` is where the session would fall back to, worked out from config alone: no engine health, and no check that a binary is installed. It is `null` when the chain is empty or has nothing the session may use. It is reported whatever the mode, so a client can decide what to show for `auto-resume`.
- `GET /api/fallback-preview?engine=&model=&employee=` answers `{ fallback }` with the view a new session with that selection would start with (the config's default mode, the chain's target, the engines it may pick), which is what the new-chat chip shows before any session exists. Department-scoped callers are refused it, as they are the chains endpoint.
- `label` is the model id when there is one, else the engine name. For another Claude account it is `claude:<account>`, followed by ` · <model>` when a model is resolved.

The target follows the same rules as the switch itself. A local Claude session walks its own account's chain. A department-scoped session takes only Claude-account entries and opencode entries (a scoped session runs on `claude` or `opencode` and nothing else), and every target stays scoped. A remote session takes only engines that can also run on its host. The model is worked out by the same code as the switch: a model the chain entry writes (or an opencode group member's), else, on another engine, the session's model mapped through its own engine's `fallbackModelMap` when the substitute serves it (see [fallback chains](fallback-chains.md) for the one rule), else the substitute's configured or default model. A Claude account keeps the engine, and the session's model passes through the map of the session's own account. A local session of another engine that is standing on Claude keeps the Claude model it is running when it moves to a link that names a `profile`; a Claude link with no `profile` gets the mapped model, else the engine's default.

## Choosing a fallback model for one session

By default a session falls back along the config's chain. The operator can instead name the engine and model one session switches to, so the choice does not depend on how the chain is configured.

- **Set it.** `PUT` or `PATCH /api/sessions/:id` with `{ "fallbackTarget": { "engine": "codex", "model": "gpt-5.6-sol" } }`; `{ "fallbackTarget": null }` clears it and the session follows the chain again. It is stored per session (`sessions.fallback_target`) and survives a restart. The request is refused with a reason when the engine is unknown or not installed, the model is not one the engine offers, the session is department-scoped and the engine is not claude, or the session runs on a remote host and the engine cannot run there. `POST /api/sessions` takes the same `fallbackTarget` (absent, or `null`, leaves the session on the chain, or on its parent's target when the parent passes it on) and refuses it with the same reasons, creating nothing. The web composer's fallback chip is on the new-chat screen too, where the choice rides on the create request, and it stays usable while a turn runs. Its menu has "Choose fallback model…" (the same engine, model and search picker as the new-chat selector, offering only the allowed engines) and "Use config fallback". An existing chat has the same menu in its inspector's Model section, above the chain itself: one target a line, the one in use and the next one marked, whose chain it is, and "Edit chain", which opens the editor that writes it (`/org?employee=<name>&edit=fallback`, or `/settings/engines?chain=<engine>` / `?chain=claude:<account>`). A model chosen for the chat alone is shown there as an override, with "Remove override".
- **What a limit does.** In `fallback` and `fallback-children`, a usage limit switches the session to exactly that engine and model. It never uses the chain instead. When the chosen target cannot serve at that moment (the engine is not installed or not available to this session, has hit its own limit, no longer offers the model, or is the model that just hit its limit), the session parks and resumes when its own limit resets, as `auto-resume` does, and the notice and the session's last error say why. In `auto-resume` the target is kept but unused.
- **Same engine.** A target on the session's own engine (for example another Claude model) is a model change on the account the session is on. Engine health is not consulted for it, because a limit is recorded per engine and may have been the old model's alone.
- **Children.** A `fallback-children` session passes its target on with the mode, to children created by spawns and delegations. Any other child gets no target. A child is checked against its own filters when the limit comes, so a target it may not use parks it.
- **Applying a change to the sessions already beneath it.** A child takes its parent's mode and target only when it is created, so changing the parent later never reaches the sessions already running. `PUT` or `PATCH /api/sessions/:id` takes `applyToChildren: true` beside `fallbackMode` and/or `fallbackTarget` and writes the same values to every live session beneath it, at any depth (an archived session is skipped, the walk still passes through it). Each descendant is checked against its own filters first (a department-scoped one takes claude only, a remote one only the engines that run there), and one that may not have the target refuses the whole request with a 400 naming it, writing nothing, the session itself included. The answer carries `cascade: { changed: [{ sessionId, employee, title }], failed: [{ sessionId, error }] }`, and `207` when a row could not be written after the checks passed. The flag is refused with an engine or profile change, and without a fallback field. `GET /api/sessions/:id` reports `fallback.childSessions`, the number it would reach. The web composer's fallback chip asks "Just this one" / "This one and all N" / Cancel whenever a change is made on a session that has child sessions.
- **MCP.** Not exposed through the MCP tools.

## Starting on a chosen profile

A session normally runs on its agent's Claude login (the default profile when the agent names none). It can instead be started on one of the declared accounts (`engines.claude.accounts.<name>`) by naming it in the `engine` field as `claude:<name>`, the spelling a chain entry already uses:

- **Where.** `POST /api/sessions` and `POST /api/delegations` take `"engine": "claude:friend"`; so do the MCP tools `spawn_session` and `delegate_task`, which pass the string through unchanged. The session runs the `claude` engine on that account. The choice is made at creation but is not final: the operator can change a running session's profile (see [Switching a running session](#switching-a-running-session)); `PATCH`/`PUT /api/sessions/:id` still refuses an `engine` of the `claude:<name>` form with a 400, and takes `profile` instead. A bare engine name means what it always did, and a Todo's engine override outranks the request's engine, profile included.
- **Stored and reported.** The account's canonical directory is stored on the session (`sessions.claude_config_dir`, null when the session runs as its agent does). The session wire carries `claudeProfile: { name, key }` (`name` is null once config no longer declares the account), or null.
- **What follows it.** The session's own account is the chosen one wherever it used to be its agent's: the profile its turns spawn with, the account a usage limit is recorded against, the signed-in check, the thread slot, and the chain. A rate-limit swap onto another account still wins while its window stands, and when it ends the session returns to the chosen profile, not to the agent's. A chosen profile is a named target, so the session is never reordered at creation because another account is out of allowance.
- **Chain.** Precedence is unchanged (the session's own target, then its agent's `fallback`, then the account's chain, then the engine's). With no agent, or an agent without a `fallback`, the session inherits the chosen account's own chain, and the chosen account never appears in it as its own fallback.
- **Fork.** A duplicate of the session starts on the same profile, because its transcript lives there.
- **Preview.** `GET /api/fallback-preview?engine=claude:<name>` shows the chain such a session would get.
- **The own login, unbalanced: `claude:@own`.** When the session's chain opens with a [balanced group](fallback-chains.md#balanced-groups) holding its own login, a start that names no account is spread across the group. `"engine": "claude:@own"` is the way to ask for the agent's own login and nothing else: the gateway's login for an agent that names no profile, the agent's own named profile when it has one, and a remote agent's host login. The session is the `claude` engine (the stored engine is never the sentinel) with no profile and no `transportMeta.accountPick`, so no turn of the rotation is spent and nothing records it as balanced. The choice itself is recorded as `transportMeta.ownLogin: true`, written in the same write as the pick (never beside one): by `claude:@own` at creation (a spawn or a delegation; a Todo's dispatch override cannot name a profile, so it cannot name this either), and by a switch that names no profile (`profile: null` or `""`, including a session's own switch when it is applied). A switch to a named profile, to another engine, or the balanced switch back onto Claude clears it, as does anything that writes a pick. Nothing on the server routes on it: a session with the marker and a session older than balancing (no pick, no marker) both walk their own chain unbalanced. It records intent for the web, which reads only `ownLogin === true`: the chip of an existing chat reads "Main login" ("Own login" for an agent on a named profile) instead of "Own login", only where the chain has a home group. A duplicate copies the marker with the rest of the session's meta. It keeps its agent's chain, group included: at a usage limit it walks that chain as any session does, which is how the operator's chain, not the pin, lets it move to another account. The sentinel is not an account name (names start with a letter or a digit), it is not refused for a remote agent or a department-scoped caller (it spends no other account's allowance), and `PATCH`/`PUT /api/sessions/:id` refuses it like a profile: to move a running session onto its own login send `"profile": null`, which also drops an earlier balancer pick.
- **Refused.** An undeclared name is a 400 listing the declared ones, and so is an account declared on another host (`remoteHost`), which only a remote agent's fallback can use; a remote agent is a 400 (it runs on its host's login); a department-scoped caller is a 403 (its department's separate allowance is not its to spend elsewhere), and so is any caller but the operator naming a profile for a member of a scoped department (an unscoped agent, such as the session working that department's Todo, would otherwise move it off its own account). The operator may pick a profile for any local agent, and the new-chat picker offers only the accounts on this machine.

## Switching a running session

A session's engine, Claude profile or model can change after it started, by two routes, one write behind both (`switchSessionTarget`).

- **The operator's selector.** `PATCH`/`PUT /api/sessions/:id` takes `profile` (a declared account's name, or `null` for the session's own login, with the `claude` engine) beside `engine`, `model` and `effortLevel`. It applies at once, only while no turn is running, waiting or queued, and the next turn runs on the new target. The left conversation is parked, so a return to it resumes it; the new one is told where the history is: a pointer to `read_session` on the session's own id, and for an unscoped session the left Claude transcript's path. The earlier messages are not pasted. A transcript notice records it ("changed by the operator"). Refused with a 400: a profile with a non-claude engine, an undeclared profile, a remote agent's session (it runs on its host's login), and, for a department-scoped session, an engine other than claude or opencode, or opencode while `engines.opencode.mode` is not `server` or where it would run on a Windows gateway itself (the profile may change).
- **The session's own switch.** `compact_session` takes optional `engine`, `profile` (`""` is the session's own login) and `model`. The gateway compacts the session first (the engine's own compaction, as for any `compact_session`), then resumes it on the target when the resume turn starts. A model change on the same Claude account continues the same conversation, compacted in place. Any other move opens a new conversation on the compaction summary, then the handoff. If the compaction does not produce a summary (it failed, hit a usage limit, could not be confirmed, left a summary over 24,000 characters, or the engine has no compaction, as Codex has none), the session still lands on the target with the handoff and the history pointer, and the notice says so; the earlier conversation is never pasted into the new one. If the target is no longer valid when the resume starts (the profile was removed, the engine is gone, its allowance is spent, or the operator changed the session meanwhile), the session stays where it was and is told so.
- **Which targets.** A target the session may not have is refused before anything is claimed, with the list of valid ones in the error: the installed engines (a department-scoped session sees claude, and opencode while it runs in server mode), Claude's profiles with their allowance (own login first), and each engine's models, bounded, with "+N more" and how to ask for one engine's full list (`engine: "<name>", model: "?"`). `engine: "?"` asks for the list. The session's own target, and a target out of allowance, are refused for the session itself (the operator may choose either). The same one-per-ten-minutes limit as any `compact_session` applies, and a stop between the call and the resume withdraws the switch.

## MCP

`delegate_task` and `spawn_session` take an optional `fallbackMode` (`fallback`, `fallback-children` or `auto-resume`). Left out, the new session follows the inheritance rule above. A bad value is refused with a 400 that names the three.

Both also take `notifyParent`: `false` creates the child already detached, so nothing it does wakes the caller (see [Detaching a session from its children](../session-detach.md)).

When a delegation lands in a session the agent already has on the Todo, that session keeps its own mode, as it keeps its engine and model. If the delegation named a `fallbackMode` the session does not have, the response reports it under `selectionIgnored`.

Both tools also take `engine: "claude:<name>"` to start the session on a declared Claude account; see [Starting on a chosen profile](#starting-on-a-chosen-profile).
