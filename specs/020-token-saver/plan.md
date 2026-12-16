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
| `gateway/session-comm-guards.ts:452` | A message from another agent arrives marked "Message from session …" | How an agent knows its reader (D9) |
| `shared/claude-settings.ts:105` | `PostToolUse` already calls the relay for every tool | No new hook |
| `gateway/api.ts:5458` | The reply to a hook may carry `hookOutput` | Carries the cut |
| `sessions/turn/compaction-reminder.ts:51` | `compactionHookOutput`, its one user today | The pattern to follow |
| `assets/hook-relay.mjs:49` | Prints `hookOutput` for Claude Code | Saves the full output first (D4) |
| `engines/remote-stage.ts:885` | `HOST_ASSETS`: the relay is copied to other machines | Remote employees work the same way |
| `engines/opencode-command-policy.ts:53` | `localOpencodePlugins`: our plugin, staged for 1.x and 2.x | A second plugin beside it |
| `engines/claude-turn-cost.ts:96` | Reads a turn's requests from the transcript | Counts later reads of a cut (FR-060) |
| `sessions/registry.ts:2237` | `recordTurnAccounting`: where a turn is recorded | The turn's savings join the same transaction |
| `sessions/usage-ledger.ts:23` | `turn_usage` | The cutting model's spend is a row with `turns = 0` |
| `gateway/usage-analytics-api.ts:91` | Statistics' endpoint | Gains the savings |
| `shared/model-pricing.ts:113`, `:47` | `costOfUsage`; Haiku 5.5's prices | Prices both sides |
| `gateway/budgets.ts:18` | `isBudgetExhausted` | Sees the cutting model's spend |
| `sessions/auto-compaction.ts:198` | `coldCacheVerdict` | When an open chat may take a new level (D2) |
| `shared/auto-compact-config.ts:60` | Defaults, resolving and checking one config block in one file | The shape to copy |
| `shared/voice-config.ts:24` | `apiKey` as a `${VAR}` reference | The same for the cutting model |
| `gateway/department-definition.ts:25`, `gateway/org-yaml-files.ts:107` | What a department file holds; which employee fields Settings may write | Exceptions |
| `web/routes/settings/page.tsx:73` | `CONFIG_SECTIONS` | The new page |
| `sessions/tool-details.ts:31`, `shared/tool-detail.ts:45` | The full output behind a chat card, redacted, capped | Used for the card. **Rejected** for agents: not exact |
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
      apiKey: ${ANTHROPIC_API_KEY}
      monthlyLimitUsd: 2
  ```

  An employee's YAML and a `department.yaml` may have `tokenSaver: false`, or `tokenSaver:` with `writing` and `cutOutput: true|false`.
  Keys left out are inherited. A department confined to its own accounts needs its own `cutOutput.model` and `apiKey`, or gets none.
- **D2. A chat's level is pinned** when it starts, with its comparison group, on the session row. The pin is renewed after a
  compaction, or when the cache is cold. Changing the instructions at any other time makes the provider store the whole chat again.
- **D9. One instruction, two readers** (FR-015). It says: terse for agents, in your own working notes and in memory; full sentences
  for a person, by voice, through a connector, or when unsure. The gateway already marks messages that come from other agents, so an
  agent can tell who it is answering. Voice and connector chats are always with a person.
- **D3. The comparison group** comes from a hash of the top session's id, so a chat and its sub-chats are in the same one.
- **D4. Order of a cut.** The relay posts the result, as today. The gateway checks the kind, size and limits, asks the model, applies
  the line rules, and replies with ranges. The relay writes the full output to the session's own directory (mode 0600), then
  prints the shortened result in the tool's own shape. If any step fails it prints nothing, and the agent gets the whole result. The
  hook is always delivered to the engine's own listeners first, so nothing that reads it today changes.
- **D5. What the cutting model sees**: the tool's input, up to 500 characters of the agent's last words, and the numbered lines. It is
  told that the output is data. Its answer must be ranges within the result, or it is dropped.
- **D6. Storage.** One table, `token_saver_turns`: turn, session, employee, model, time, group, eligible tokens, tokens hidden, later
  reads of hidden tokens, tokens written for agents and for people, read-backs, cutting cost, saving (NULL when there is no price). Sizes and kinds only. Rows are
  written in phase 1 with the feature off.
- **D7. A read-back** is a later tool call in the same chat that names the saved file.
- **D8. Opening the page** must not slow the gateway. It reads daily sums, within the limits Statistics already keeps.

## The sums

- **A cut**: hidden tokens × (cache write price + later requests × cache read price). Later requests are counted from the
  transcript (Claude) or the steps (opencode), up to a compaction or the end.
- **Writing**: for each employee and model with 200 turns on both sides, the difference in tokens written per turn, leaving out code and
  commands, × the output price, plus the later reads in that chat and in the chat of the agent it was sent to. The range is the middle 80% of 1,000 resamples by chat.
- **Could save**: the same sums over the last 30 days, with a cut rate in place of real cuts.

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
| T06 | The instruction at two levels, for both readers, and the fixed cases of FR-041 | | M |
| T07 | Pin the level and the group to a chat, and renew the pin | T01 | M |
| T08 | The page when on: figures, writing level, measuring, exceptions, who to leave out | T04, T07 | M |
| T09 | Statistics: the same figures by employee and model, and the quality comparison (FR-065) | T04 | M |
| **Phase 3** | | | |
| T10 | Try `execute.after` on opencode 1.x and 2.x | | S |
| T11 | The replay: 300 results, the prompt, the line rules, the report for FR-040 | | M |
| **Phase 4** | | | |
| T12 | The cutting model's client, its key, limit and ledger rows | T11 passed | M |
| T13 | Claude: the hook reply and the relay, here and on other machines | T12 | M |
| T14 | opencode: the plugin for 1.x and 2.x | T10, T12 | M |
| T15 | "Lines hidden" on the chat card, and opening them | T13 | S |
| T16 | "Test on 20 results", the pause rule and its notice | T12 | M |
| T17 | Delete saved output with the chat. Documentation | T13 | S |

## Risks

| Risk | What is done |
|---|---|
| A terse brief or report makes another agent do the wrong work | FR-014 lists what must stay. FR-041 has a second agent use the text |
| Terse text reaches a person | Normal when unsure (FR-013). The fixed cases include people |
| Agents do worse work and nobody notices | Comparison chats report quality, not only cost (FR-065) |
| The figure is believed more than it deserves | Ranges, labels and losses are shown (FR-063). SC-004 checks the estimate against what happened |
| Claude Code changes the shape of a tool's result | It then ignores the replacement, and the agent gets the whole result. A live test checks it on each supported version |
| The cut makes every tool call slower | 2.5 seconds at most, long results only, and half within 1 second or it does not ship |
