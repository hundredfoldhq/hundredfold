# Implementation Plan: Token saver

**Branch**: `spec/terse-mode` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

Draft. It is settled once the operator has answered the spec's questions.

## What exists (Principle VII)

Verified against `origin/main` at `b5cb916f4`. Paths are under `packages/hundredfold/src/` unless they start with `assets/`
(`packages/hundredfold/assets/`) or `web/` (`packages/web/src/`).

| `path:line` | What it is | Use |
|---|---|---|
| `sessions/context.ts:196` | `buildContext`: the instructions every engine gets | Shorter writing is one more section |
| `sessions/context.ts:949` | `trimContext`: shortens sections past `context.maxChars` | The section is essential and tiny |
| `sessions/turn/preflight.ts:265` | Builds those instructions on every turn | Reads the chat's pinned level, not today's setting (D2) |
| `gateway/session-comm-guards.ts:452`, `sessions/callbacks.ts:421` | Messages and reports from other agents arrive marked | How an agent knows that a later message is not a person's (D9) |
| `gateway/api.ts:4244`, `sessions/context.ts:163` | A delegated chat is created with the source "web", its brief carries no mark, and the instructions give only source, channel and user | The chat looks like a person's. The instruction says who started it (FR-016) |
| `shared/claude-settings.ts:105` | `PostToolUse` already calls the relay for every successful tool call | No new hook |
| `engines/claude-interactive.ts:531` | A failed command fires `PostToolUseFailure` instead | It cannot replace output (tried on 2.1.348), so failures are never cut |
| `gateway/api.ts:5458` | The reply to a hook may carry `hookOutput` | Carries the cut |
| `sessions/turn/compaction-reminder.ts:51` | `compactionHookOutput`, its one user today | The pattern to follow |
| `assets/hook-relay.mjs:49` | Prints `hookOutput` for Claude Code | Saves the full output first (D4) |
| `engines/remote-stage.ts:885` | `HOST_ASSETS`: the relay is copied to other machines | Remote employees work the same way |
| `engines/remote-stage.ts:1040` | Deletes a chat's directory on another machine once it has been idle for 7 days | Deletes our copies there. A chat resumed later needs them put back (D4) |
| `engines/opencode-command-policy.ts:53` | `localOpencodePlugins`: our plugin, staged for 1.x and 2.x | A second plugin beside it |
| `engines/claude-turn-cost.ts:96` | Reads a turn's requests from the transcript | Counts later reads of a cut (FR-060) |
| `sessions/registry.ts:2237` | `recordTurnAccounting`: where a turn is recorded | The turn's savings join the same transaction |
| `sessions/usage-ledger.ts:23` | `turn_usage` | Statistics' half of the cutting model's spend: a row with `turns = 0` |
| `gateway/usage-analytics-api.ts:91` | Statistics' endpoint | Gains the savings |
| `shared/model-pricing.ts:113`, `:47` | `costOfUsage`; Haiku 5.5's prices | Prices both sides |
| `gateway/budgets.ts:18` | `isBudgetExhausted` sums `sessions.total_cost`, not `turn_usage` | The spend goes through `recordTurnAccounting`, which writes both. A ledger row alone would not count |
| `sessions/engine-spend.ts:56` | `recordEngineSpend`, called by the same function: charges the chat's own engine unless another is named | `engine` is set to a name of its own, or cutting in an opencode chat would use up opencode's allowance. `numTurns` is 0, or each cut would count as a turn |
| `sessions/auto-compaction.ts:198` | `coldCacheVerdict`: never cold below `minContextTokens`, 100,000 unless set | When an open chat may take a new level. Called with `minContextTokens: 0`, or small chats would never take one (D2) |
| `shared/auto-compact-config.ts:60` | Defaults, resolving and checking one config block in one file | The shape to copy |
| `shared/voice-config.ts:24` | `apiKey` as a `${VAR}` reference, never the key itself | The same for the cutting model. That alone does not hide the key from agents (next row) |
| `shared/child-env.ts:63` | `voiceKeyEnv`: takes the voice keys out of the gateway's environment, so no engine and no shell inherits them | The cutting key must join it, or every agent could read it (FR-028) |
| `shared/claude-auth.ts:136` | Takes `ANTHROPIC_API_KEY` in the environment as a working Claude login | Why the cutting key needs a name of its own (D1) |
| `gateway/department-definition.ts:25`, `gateway/org-yaml-files.ts:107` | What a department file holds; which employee fields Settings may write | Exceptions |
| `web/routes/settings/page.tsx:73` | `CONFIG_SECTIONS` | The new page |
| `sessions/tool-details.ts:31`, `shared/tool-detail.ts:45` | The full output behind a chat card, redacted, capped | Used for the card, and for "Test on 20 results". **Rejected** for agents: not exact |
| `engines/sse-pty-proxy.ts:89` | Forwards Claude's requests unchanged | **Rejected** as the place to cut |
| `mcp/__tests__/tool-manifest-budget.test.ts:11` | `MAX_MANIFEST_TOKENS` | Untouched: no new tool |

Nothing in the gateway calls a small model directly today. The cutting model's client is new.

## Constitution check

- **II**: rung 3. It judges its own result and pauses itself. The spend is capped (FR-028).
- **IV**: rung 1. An existing hook, prompt and config file are extended. No MCP tool.
- **V**: one cutting model client, no provider interface. Cutting is not written until phase 3 passes.
- **VI**: the line rules, the choice of setting, the savings sum and the pause rule are tested. The clock, the prices and the model
  are passed in.

## Decisions

- **D1. Settings.** In `config.yaml`, checked when it loads. A bad value turns that part off and is named on the page.

  ```yaml
  tokenSaver:
    enabled: false          # the main switch
    writing: short          # between agents: normal | short | shortest
    compare: true           # 1 new chat in 10 runs without it
    cutOutput:              # phase 4
      enabled: true
      model: claude-haiku-5-5
      apiKey: ${HUNDREDFOLD_CUTTING_API_KEY}   # no default
      monthlyLimitUsd: 2
  ```

  `apiKey` has no default. If it is missing, or the variable is not set, cutting is off and the page says which. `${ANTHROPIC_API_KEY}` is
  refused: agents would not use it (it is stripped from their environment, `engines/claude-interactive.ts:3356`), but while it is set the
  gateway takes the default Claude login as working without looking at the login file, so an expired login goes unnoticed. When the config loads,
  the key is taken out of the gateway's environment as the voice keys are, so no agent inherits it. The page shows the name of
  the variable and whether it was found, as a key is never typed into Settings.

  An employee's YAML may have `tokenSaver: false`, or `tokenSaver:` with `writing` and `cutOutput: true|false`. A `department.yaml` may
  have the same, and `cutOutput:` there may instead be a block with `model`, `apiKey` and `monthlyLimitUsd`. Keys left out are inherited,
  with one exception: a department confined to its own accounts never inherits `cutOutput`. Without a block of its own it gets no cutting.
- **D2. A chat's writing level is pinned** when it starts, with its comparison group, on the session row. The pin is renewed after a
  compaction, or when the cache is cold at any size. Changing the instructions at any other time makes the provider store the whole chat
  again. **Cutting is not pinned**: the gateway reads today's setting, limit, pause and exceptions for each result (FR-005). Only the
  comparison group holds, so a comparison chat is never cut.
- **D9. One instruction, two readers** (FR-015). The style follows where the text goes, not who wrote last: in a person's chat everything is
  normal, even straight after an agent's report, and only what is sent with a tool is terse. An agent needs two facts for that. Who started the chat
  is the first line of the instruction itself, not of "Current session", so a chat without the token saver gets exactly what it gets today. It comes from
  the chat's parent and source, and never changes. Whether a person has written since is visible: Hundredfold's and agents' messages carry a
  mark, a person's do not. A compaction can remove those messages, so the gateway keeps a flag on the session row, set by the first message a person
  sends, and the instruction says so when the pin is renewed after the compaction (D2). A message of ours without a mark makes the agent write
  normally, which is the safe way to be wrong.
- **D3. The comparison group** comes from a hash of the top session's id, so a chat and its sub-chats are in the same one.
- **D4. Where the full output is.** The gateway keeps it, exact and unredacted, in a file under its home (mode 0600, one directory for each
  chat), and deletes it with the chat. The chat card opens that one. The agent's copy is in the chat's directory on its own machine. Before a
  turn on another machine, the gateway puts back any copies that are missing there. Copies there go when that directory is cleaned up.
  **Order of a cut.** The relay posts the result, as today. The gateway checks the kind, size and limits, asks the model, applies
  the line rules, and replies with ranges. The gateway saves its file, the relay writes the agent's copy (mode 0600), then
  prints the shortened result in the tool's own shape. If any step fails it prints nothing, and the agent gets the whole result. The
  hook is always delivered to the engine's own listeners first, so nothing that reads it today changes.
- **D5. What the cutting model sees**: the tool's input, up to 500 characters of the agent's last words, and the numbered lines. It is
  told that the output is data. Its answer must be ranges within the result, or it is dropped. No reason is asked for: the line that
  replaces a run has a count and a path. Its reasoning is turned down or off, whichever T11 finds still cuts well: in the trial it was 97% of what the model wrote.
- **D6. Storage.** One table, `token_saver_turns`: turn, session, employee, model, time, group, eligible tokens, tokens hidden, later
  reads of hidden tokens, tokens written for agents and for people, read-backs, cutting cost, saving (NULL when there is no price). Sizes and kinds only. Rows are
  written in phase 1 with the feature off.
- **D7. A read-back** is a later tool call in the same chat that names the saved file, or runs the same command again with no file written
  in between. The second is a guess, and it counts against the feature.
- **D8. Opening the page** must not slow the gateway. It reads daily sums, within the limits Statistics already keeps.

## The sums

- **A cut**: hidden tokens × (cache write price + later requests × cache read price). Later requests are counted from the
  transcript (Claude) or the steps (opencode), up to a compaction or the end.
- **Writing**: for each kind of text, the mean length in chats with it against comparison chats. The shortening, weighted by how much of
  each kind was written, × what that text cost to write and to read again, there and in the chat of the agent it was sent to. The range is
  the middle 95% of 1,000 resamples. Both the groups and the resamples go by top chat, with its sub-chats. One text counts as 12,000 characters at most, so that one long brief does not decide it.
- **The instruction**: its tokens × every request in chats that had it, at the cache read price, plus storing it once. At 379 tokens,
  0.14% of the cost.
- **Could save**: the same sums over the last 30 days, with a published or trial rate in place of the measured one.

## Tasks

To be split into Todos once the operator approves. None has been created. Size: S is under a day of one agent's work, M one to two.

| | Task | Needs | Size |
|---|---|---|---|
| **Phase 1** | | | |
| T01 | Config block: types, defaults, checks, and resolving employee, department and installation | | S |
| T02 | `token_saver_turns`, written with each turn: kinds and sizes from the hook (Claude) and the stream (opencode) | | M |
| T03 | The sums, as pure functions with recorded turns as tests | T02 | M |
| T04 | Endpoint for "could save" and "has saved", operator only, classified in every route table | T01, T03 | S |
| T05 | The settings page: off, not enough data, phone | T04 | M |
| **Phase 2** | | | |
| T06 | The instruction at two levels, for both readers, starting from the draft in R9; who started the chat and whether a person has written (FR-016); and the fixed cases of FR-041 | | M |
| T07 | Pin the writing level and the group to a chat, and renew the pin at any size | T01 | M |
| T08 | The page when on: figures, writing level, measuring, exceptions | T04, T07 | M |
| T09 | Statistics: the same figures by employee and model, and the quality comparison (FR-065) | T04 | M |
| **Phase 3** | | | |
| T10 | Try `execute.after` on opencode 1.x and 2.x | | S |
| T11 | The replay: real results through the API until 300 are cut, with reasoning low and off, the prompt, the line rules, loss up to the next compaction, the report for FR-040 | | M |
| **Phase 4** | | | |
| T12 | The cutting model's client, its key (hidden from agents, with a test), limit and accounting (engine and turns set). Never for a confined department without its own (FR-031). The page's cutting settings, with no key and limit reached | T11 passed | M |
| T13 | Claude: the hook reply, the relay and the two copies, with putting copies back on other machines | T12 | M |
| T14 | opencode: the plugin for 1.x and 2.x | T10, T12 | M |
| T15 | "Lines hidden" on the chat card, and opening them | T13 | S |
| T16 | "Test on 20 results", the pause rule and its notice | T12 | M |
| T17 | Delete the gateway's saved output with the chat, and check that the other machine's copy goes with its directory. Documentation | T13 | S |

## Risks

| Risk | What is done |
|---|---|
| A terse brief or report makes another agent do the wrong work | FR-014 lists what must stay. FR-041 has a second agent use the text |
| Terse text reaches a person | Everything in a person's chat is normal (FR-012), and so is anything unclear (FR-013). The fixed cases include a manager's chat after an agent reports back |
| Agents do worse work and nobody notices | Comparison chats report quality, not only cost (FR-065) |
| The figure is believed more than it deserves | Ranges, labels and losses are shown (FR-063), and nothing at all while the range includes zero (FR-062). SC-004 checks the estimate against what happened |
| Claude Code changes the shape of a tool's result | It then ignores the replacement, and the agent gets the whole result. A live test checks it on each supported version |
| The cut makes every tool call slower | 2.5 seconds at most, long results only, and half within 1 second or it does not ship |
