# Auto-compaction of long sessions

Contributor notes. For how to use this, see [Compacting long chats](../auto-compaction.md).

Hundredfold can compact a long session **before** running its next turn. There are two triggers:

- **Context budget.** The session's context has reached a set size, whether or not it has gone idle. On by default for Claude, at 400k tokens.
- **Cold cache.** The session has sat idle past its engine's prompt-cache window and has at least 100k tokens of context. On by default for Claude (idle for an hour); off for opencode.

400k is Claude Code's own auto-compact window on a 1M-token model. Hundredfold raises that window to the full 1M on the sessions it starts (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`), so Claude Code does not compact in the middle of a turn, and applies the 400k itself, between turns.

## Why

An engine keeps a session's context in the provider's prompt cache for a short time after each request. Inside that window, a new turn re-reads the context at the cached price (about a tenth of the input price on Claude). Once the window has passed, the next turn pays full price to read the whole context again, plus the cost of writing it back into the cache. The turns after it then re-read all of it too.

For a long session that has gone cold, it is cheaper to compact first. The compaction reads the full context once, which the waiting turn was about to do anyway. The waiting turn and every turn after it then run on the summary.

The saving comes on the turns **after** the compaction, not on the compaction itself. A session that goes cold and then gets only one more short message saves little. A session that is picked back up for real work saves a lot.

A session that keeps taking turns never goes cold, so the cache-window trigger never fires for it. The engine's own compaction then decides, and it waits for the model's context ceiling. opencode compacts at `limit.context − maxOutput`, which is about 968k tokens on a 1M-token model with the default 32k output. Its `compaction.reserved` setting does not lower that threshold unless the provider declares `limit.input`, and most do not. The context budget (`maxContextTokens`) is the threshold Hundredfold applies itself: once a session's context reaches it, the next turn compacts first, cache warm or not.

## Configuration

Set it per engine, in `~/.hundredfold/config.yaml`. Only `claude` and `opencode` support it; putting the block on another engine is a config error.

```yaml
engines:
  claude:
    autoCompact:
      enabled: true              # default: unset, which turns both triggers on for claude; false turns both off
      cacheWindowSeconds: 3600   # default 3600
      minContextTokens: 100000   # default 100000
      maxContextTokens: 400000   # default 400000
  opencode:
    mode: server                 # opencode can only compact in server mode
    autoCompact:
      enabled: true
      cacheWindowSeconds: 300
      minContextTokens: 100000
      maxContextTokens: 300000   # default: no budget
```

| Setting | Default | Meaning |
|---|---|---|
| `enabled` | unset | `true` turns on the cold-cache trigger, and on opencode it is also what lets a budget apply. `false` turns both triggers off, Claude's defaults included. Unset, Claude has both triggers (the cold-cache one after an hour idle, the budget at 400k); opencode has neither. |
| `cacheWindowSeconds` | `3600` (claude), `300` (opencode) | How long after the engine's last activity its cache is treated as cold. At least 1. |
| `minContextTokens` | `100000` | The cache-window trigger leaves sessions whose last turn read fewer tokens than this alone. At least 1000. |
| `maxContextTokens` | `400000` (claude), none (opencode) | The context budget. A session whose last turn read at least this many tokens is compacted before its next turn, whether its cache is warm or cold. At least 1000. With no budget, warm sessions are left to the engine's own compaction. |

Picking `maxContextTokens`: set it well above the size a session compacts down to. That size is the system prompt and tool definitions, plus the summary, plus whatever recent turns the engine keeps word for word. For a Hundredfold session on opencode that is often 50k–100k tokens. If the budget is below it, compaction cannot get the session under the budget. The hold described below then limits it to one compaction per quarter-budget of growth rather than one on every turn, but most of those compactions buy little.

Picking `cacheWindowSeconds`:

- **Claude**: Claude Code writes its prompt cache on the 1-hour tier for a subscription login, so the default is `3600`. Where it uses the 5-minute tier (an API key, unless you opt in to the longer one), set `300`. A subscription drops to 5 minutes while it is in usage overage; the window does not follow that. A window shorter than the real cache TTL wastes compactions on sessions that were still warm. A longer one misses some cold ones.
- **opencode**: set it to your provider's cache lifetime. `300` is a conservative guess. opencode in `run` mode has no compaction Hundredfold can call, so the setting does nothing there.

The config is validated when it loads and when it is saved from the dashboard. A quoted number, a negative value, an unknown key, or the block on an engine that cannot compact are all reported as errors.

## When it fires

First, all of these must be true:

1. A trigger is on for the session's engine (see `enabled` above), and the engine can compact (Claude, or opencode in server mode).
2. The turn is not a compaction itself: an operator's `/compact`, or a session's own `compact_session`. It is also not another native command such as `/clear`.
3. The session already has a conversation on this engine, and has no engine switch pending. After a switch, the engine's own conversation is behind the chat, so there is nothing sensible to compact. A Claude session moved back from a stand-in (another account, or another engine's fallback) is not switched: it resumes its own conversation, so its first turn back compacts like any other, and the sync transcript is sent after the compaction. The move-back also puts back the context size the conversation had when it was left, since the stand-in's turns overwrote the meter.
4. The context meter has a reading. The meter is the input size of the session's last turn as the engine reported it. An unread meter never counts as "long".

Then the turn compacts first if either trigger applies.

**Cold cache.** The trigger is on (the default for Claude, or `enabled: true`), and both of these are true:

- The meter is at least `minContextTokens`.
- The engine's last activity on this conversation is at least `cacheWindowSeconds` ago. "Last activity" is the latest turn Hundredfold completed on it or, for Claude, the latest turn typed straight into its terminal that Hundredfold has synced. With no record of activity, the session is not treated as cold.

**Context budget.** A budget is in force, the meter is at least that, and the session is not on hold. `minContextTokens` and the cache window do not apply to this trigger.

Otherwise the turn runs exactly as it would without the feature. If both triggers apply, the compaction is reported as a cold-cache one.

### The budget hold

A compaction does not always get a session under its budget. The system prompt, the tool definitions and the turns the engine keeps verbatim may already add up to more, or a heavy turn may follow straight after. If the budget fired again on the next turn, it would compact on every turn and gain nothing. So an auto-compaction that leaves the session at or over the budget puts it on hold. The hold records the session's **floor**, the size it landed at:

- If the engine reported a size after the compaction, that size is the floor. Claude does this.
- If it did not, the next turn's reading is the floor. opencode does not report one.

A compaction that reports landing under the budget sets no hold.

While a session is on hold, the budget fires again only once the context reaches the higher of the budget and the floor, plus a quarter of the budget. With a 300k budget and a 310k floor, that is 385k. So growth always re-arms the budget, and a budget the session cannot get under costs at most one compaction per quarter-budget of growth.

Other readings also move the hold:

- **A reading under the budget lifts it.**
- **A lower reading that is still over the budget lowers the floor.** For example, an operator's `/compact` or the engine's own compaction brings a session held at 600k down to 320k. The floor becomes 320k, and the budget re-arms from there.
- **A different engine ignores it and clears it.** The hold applies only to the engine whose compaction set it. If the session switches engines, the next decided turn ignores it and clears it.

The hold never stops the cold-cache trigger. A skip while held is logged at `debug` level as `budget-held`.

A failed compaction sets no hold, so the next turn tries again. A duplicated session does not inherit its source's hold.

## Where it runs

Inside the turn it precedes, between the turn's preflight and its engine run. Every transport reaches an engine through the same turn runner, so it applies the same way to the web chat, the CLI view's composer, connectors, cron jobs, and delegation callbacks.

Because it runs inside the turn:

- **Ordering is kept.** The turn already holds the session's queue slot, so nothing can run between the compaction and the message it was for. A message that arrives meanwhile waits behind both.
- **It can't compact twice.** The decision is made once per turn. A confirmed compaction resets the context meter and marks the engine as just active. If it left the session at or over its budget, it also puts the session on hold. Either way the next turn cannot fire it again, even if the message's own turn then fails.
- **It is not a separate turn.** There is no extra receipt and no extra callback to a parent session. The turn it precedes reports as it always would. The compaction's cost is recorded in the session's spend ledger.

## What you see

- A live status line while it runs, for example `🗜️ Session idle 42m with 180k tokens of context (past its 5m cache window) — compacting it before the next message…`, or for the budget, `🗜️ Session at 320k tokens of context (past its budget of 300k tokens) — compacting it before the next message…`
- A notice when it's done: `🗜️ Auto-compacted this cold session before the next message (180k tokens → 9.0k tokens; idle 42m, past the 5m cache window).`, or `🗜️ Auto-compacted this session before the next message (it was 320k tokens; past its context budget of 300k tokens).` opencode reports only the size before.
- If it didn't work: `⚠️ Auto-compaction of this cold session didn't complete (<reason>), so the next message runs on the full context.` For the budget, the notice says "this session" instead of "this cold session".

## Failure never drops the message

An error, a usage limit, an engine that never confirmed the compaction, or an exception is logged and shown as the notice above. The message then runs on the full context as planned. A usage limit is left to the message's own turn, which takes the normal rate-limit path.

A failed compaction is not remembered: nothing is recorded against the session, so the next turn decides again from the same facts and tries once more. That includes a failed message after it. A turn that failed, for example on an expired login, leaves no mark of activity, so once the session can run again the next message still finds it cold and compacts it first.

The one exception is preemption. If the operator presses Stop, or something else interrupts the session, while it is compacting, the turn ends there, as it would have ended the engine run it was about to start.

A new operator message does **not** interrupt an auto-compaction in progress, even with `sessions.interruptOnNewMessage` on. It waits, as it waits for an operator's `/compact`: cutting the compaction off would waste it, and the next turn, still cold, would only start it again.

## What the compaction keeps

The compaction is the engine's own: Claude Code's `/compact`, or opencode's summarize. Claude gets a one-line focus that asks it to keep the task and its goal, decisions made and why, exact identifiers (Todo and session ids, branches, paths, PRs), work delegated and still awaited, and open problems. The focus also names any child sessions still running, since their results will arrive into the compacted context. opencode's summarize takes no focus.

A session can also move itself to another engine, Claude profile or model through `compact_session`; see [Switching a running session](session-fallback-mode.md#switching-a-running-session).

### The instructions survive every compaction

A compacted session comes back under the same instructions a fresh one of its agent starts with (persona, operating rules, session context, and a scoped department's own scope), whether the compaction was auto, the operator's `/compact`, the session's own `compact_session`, or the engine's own (see below). Nothing is pasted into the resume turn, so a compaction does not cost the instructions again.

- **Claude.** The system prompt is given at spawn and sits outside the conversation, so a summary cannot drop it. Claude Code also reads the working directory's `CLAUDE.md` again after compacting, which for a scoped department is the department's own file, not the root one. Checked live on Claude Code 2.1.328: a fact present only in the appended system prompt, and one present only in `CLAUDE.md`, were both answered correctly after `/compact` with no file read.

  Claude Code also compacts by itself, when its context fills, between turns or in the middle of one. Checked live on 2.1.329, on a gateway whose requests to the API were recorded (an open session, a department-scoped one, and one resumed after a gateway restart, each compacted five or more times, some in the middle of a turn):
  - **System prompt.** The persona, the session context and a scoped department's scope are in the request's `system` on every request after every compaction. They are never in the conversation, so no summary holds them.
  - **`CLAUDE.md`.** Claude Code puts the working directory's file back as the first message after every compaction, ahead of the summary: the root file for an ordinary session, the department's own for a scoped one (its instructions and the scope paragraph, never the root's).
  - **The Todo board reminder.** This is the one piece a compaction takes. It rides on the turn's own message, which the summary replaces, so a compaction in the middle of a turn left the rest of that turn without it (it also dropped out of the summary after a second one), until the next turn added it again. Claude Code runs the `SessionStart` hook with `source: "compact"` after each compaction, whoever started it, and what the hook prints goes into the conversation. The hook relay posts that event to the gateway, which answers with the reminder the session's latest turn carried, and the relay prints it. So it is given back once per compaction. A turn that carried none (a session without the Todo tools, an instance with the reminder off, an engine command such as `/compact`) gives back none. A remote session's relay copy is staged on the host once, so it prints the reminder only after that copy is staged again.
  - **Resumed sessions.** A session that is spawned again with `--resume` is given the same system prompt and reads `CLAUDE.md` again, so it behaves like one that was never stopped.
- **opencode (server mode).** The system prompt travels in the first user message, which a summary replaces, so the compaction puts it back itself: 1.x posts it again straight after the summary; 2.x prefixes the next prompt with it. The same holds when opencode compacts a session on its own, as it does once a turn's context crosses the model's budget: 1.x posts the system prompt once the turn has settled (and before the next prompt, if the session's history still shows a compaction with no re-seed after it); 2.x notes it on the session for the prompt after. A turn that did not compact sends nothing. A re-seed that fails is retried, and if it still fails the session is told in a notice.

The resume turn after a compaction is therefore only the handoff, verbatim (`compact_session`) or, after an auto-compaction, the message that was waiting.

There is no handoff here, unlike `compact_session`. The session did not choose the moment, so it had nothing to write. Agents are told this in the template `CLAUDE.md`: when they pause long work, they should leave its state somewhere a summary will keep it.

## Checking the saving

Each auto-compaction writes one line to `logs/gateway.log`:

```
[auto-compact] session=<id> engine=claude outcome=compacted trigger=cold idleSec=2520 windowSec=300 context=180000 pre=180000 post=9000 costUsd=0.4210 durationMs=23015
[auto-compact] session=<id> engine=opencode outcome=compacted trigger=budget budget=300000 context=320000 pre=320000 post=- costUsd=0.0200 durationMs=41230
```

`budget`, `context`, `pre` and `post` are sizes in tokens; `-` means the engine reported none (opencode reports no size after compacting). The keys avoid the word "token" because the logger redacts any `…token…=` value. `outcome` is one of `compacted`, `unconfirmed`, `failed`, `rate-limited`, `preempted` or `not-planned`. Outcomes other than `compacted` and `preempted` are logged at `warn` level with the error. `grep '\[auto-compact\]'` lists every compaction. Compare the session's spend before and after in the ledger (`hundredfold limits`, or `cost_report`) to see the effect. A session left alone is logged at `debug` level with the reason (`context-small`, `cache-warm`, `budget-held`, …), except that a session at or over `minContextTokens` skipped for any other reason (`engine-switch`, `no-engine-session`, `activity-unknown`, an engine that cannot compact) is logged at `info` as `[auto-compact] session=… engine=… outcome=skipped skip=… context=…`.

An engine whose cold-cache trigger is **off** (opencode by default, or any engine with `enabled: false`) says so too: a turn on a session at or over the engine's `minContextTokens` whose engine conversation has sat idle past `cacheWindowSeconds` (a cold resume the policy would have compacted) logs `[auto-compact] session=… engine=… outcome=skipped skip=disabled context=… idleSec=… cold=true|unknown config=absent|off hint="set engines.<engine>.autoCompact.enabled: true …"`. It is one line per cold turn, which the cache window rate-limits; a warm turn, an operator's `/compact` and a short session log nothing, and a session whose idle time is unknown (`cold=unknown`) is logged once per engine. `config=absent` means the engine has no block (only opencode can log that, since Claude's trigger is on without one); `config=off` means there is one that leaves the trigger off: `enabled: false` for Claude, or no `enabled: true` for opencode. A session over its budget is compacted by the budget trigger instead, and logs that line. A fleet of long sessions on an engine that never appears in `grep '\[auto-compact\]'` is therefore a policy that was never turned on, not a policy that found nothing to do. A message that wakes a session (a Todo tag, a child's callback) is a turn like any other: it compacts a long cold session when the engine's cold-cache trigger is on, and runs on the full context when it is off and the session is under its budget.

## Limits

- **Idleness is inferred, not read from the provider.** Nothing reports when a provider actually evicted a cache, so the window is a setting.
- **A turn that failed before filing its conversation doesn't count as activity.** The session can then look colder than it is and compact one turn early.
- **Claude turns typed into the terminal count once Hundredfold has synced them.** One typed moments before a message and not yet synced is missed.
- **The meter is the last turn's input size, not the next turn's.** A session with a huge prompt waiting but a short history is not compacted.
- **On opencode, a heavy turn straight after a compaction sets the floor.** opencode reports no size after compacting, so the floor is the reading at the end of the message turn the compaction ran in front of, and that includes the turn's own growth. If one turn takes a session from the compacted ~80k to 600k, the floor is 600k, and the budget waits until 675k. Claude reports the compacted size, so the same turn there is compacted on the next turn. The cost is bounded at a quarter of the budget past that reading, and it applies only when a single turn grows past the budget.
- **The budget is checked between turns, not during one.** A single long agentic turn can grow well past the budget. Hundredfold compacts before the turn after it. Within the turn, the engine's own compaction still applies at the model's ceiling. On opencode that compaction does fire in server mode below the raw context limit, at `limit.context − maxOutput` (`engines/__tests__/opencode-native-compaction-e2e.test.ts`).
