# Research and decisions: Token saver

Each entry: what was found or decided, and on what evidence. Dated 2026-12-16.

## R1. Audit of the caveman skill

Source: `github.com/JuliusBrussee/caveman` at `c5fea1e0b` (2026-12-08, version 5.1). File names are in that repository.

**What it is.** Two separate things under one name: a *voice* (a skill that makes the model write less) and *Read less* (a local
proxy that shrinks tool output on its way to the provider).

**Installed** by a script, an npm package or a Claude Code plugin. The plugin's SessionStart hook puts the whole skill in the
context, a SubagentStart hook passes it to sub-agents, and a UserPromptSubmit hook reads `/caveman` commands and repeats a
short reminder on every message (`docs/technical/skills-hooks-and-plugins.md`).

**Turned on** by `/caveman`, by phrases such as "be brief", or by default at session start. Off with "stop caveman".

**Levels**: `caveman`, `ultracave` (fragments) and `megacave` (classical Chinese: "token savings are small and noisy; never
claim them", `skills/megacave/SKILL.md`). Older names such as lite and full now map to the first.

**Leaves alone** (`skills/caveman/SKILL.md`, rules 4 and 6, "When to break the rules"): code, commands, paths, API names, numbers,
quoted errors, negations, existing comments, and the user's language. Plain prose for security warnings, irreversible actions,
ordered steps, a confused user, questions to the user, and anything saved outside the chat.

**Savings, claimed and measured**

| Source | Result | Weight |
|---|---|---|
| Its own comparison with "Answer concisely." (`docs/HONEST-NUMBERS.md`) | Output 3% shorter (caveman), 35% (ultracave), 9% (megacave) | 10 prompts, one run, length only |
| LemonCrow, [issue 727](https://github.com/JuliusBrussee/caveman/issues/727) | Output −44.1%. **Total cost +0.06%.** 1,532 tokens of rules added to each run | 300 runs a side, one model |
| JetBrains, as quoted in `docs/HONEST-NUMBERS.md` | Output −8.5%, no measurable quality loss (p = 0.82) | 86 coding tasks. We could not open the article, so this is second-hand |
| A user, 662 sessions, quoted in the same file | Output was 0.3% of tokens. Net effect within ±0.2% of the bill | One person |
| Its proxy, 32 tasks (`benchmarks/trim2-bench/results/claude-REPORT.md`) | Input −16.3% (5.1% to 26.6%), cost −42.9%, 32 of 32 passed | One run per task, chosen by the project. Two tasks used 80% and 85% *more* tokens |

**Risks**: lost nuance, above all a dropped "not"; steps read in the wrong order; review findings too short to act on; and paying
for the rules on every request. The project says it has no reviewed evidence on quality: "no quality claim is published".

**Licence**: Apache-2.0 code. "Caveman" is a trademark, and naming a product with it is not allowed (`TRADEMARKS.md`). We write our
own rules and use our own name.

## R2. Where the money goes

**Method.** Every Claude Code transcript changed in the last 14 days on one build machine: about 1,400 sessions and 100,000 model
requests. Costs are list prices from `shared/model-pricing.ts`. A tool result costs its first write to the cache plus one cache
read for each later request, up to a compaction or the end. Tokens of one result are its characters ÷ 3.2.

| Kind of token | Share of tokens | Share of cost |
|---|---|---|
| Cache reads | 97.8% | 46.5% |
| Cache writes | 1.8% | 33.1% |
| Output | 0.4% | 20.4% |

| What it was for | Share of cost |
|---|---|
| Tool output, all | 21.7% |
| … files read, at least 2,000 tokens | 8.8% |
| … diffs, at least 2,000 | 2.0% |
| … MCP tools, at least 2,000 (nearly all Hundredfold's own) | 1.2% |
| … searches and lists, at least 2,000 | 0.9% |
| … builds, tests and logs, at least 2,000 | 0.5% |
| … other shell output, at least 2,000 | 0.2% |
| … everything under 2,000, and errors | 8.1% |
| What agents write, apart from code and commands (below) | 3.5% |
| What a chat starts with, read on every request | up to 16% |

Writing, with the cost of writing it and of reading it again in the same chat:

| | Write | Read again | Total |
|---|---|---|---|
| Text in chats, to people and as working notes | 0.7% | 0.5% | 1.2% |
| Briefs and messages to other agents | 0.6% | 0.4% | 1.0% |
| Commits and pull requests | 0.3% | 0.2% | 0.5% |
| Documents | 0.1% | 0.1% | 0.3% |
| Memory | 0.2% | 0.1% | 0.3% |
| Todo text | 0.1% | 0.1% | 0.2% |
| For comparison: shell commands | 4.7% | 4.3% | 9.0% |
| For comparison: code | 0.5% | 0.6% | 1.1% |
| Reasoning and formatting, which transcripts do not show | 12.9% | | |

- About 2.7% is in reach of FR-011 (chats, messages, memory and Todo text), less whatever is said to people, which transcripts do not
  separate. A message is also read by the agent that gets it. That is not in the table, so the figure for messages is low.
- A tool result is read again about 55 times, weighted by size. That, not its first reading, is most of its cost.
- Output that FR-020 allows to be cut (1,000 tokens and up) is about **3.4%** of the cost.
- **Limits.** The growth in context between requests suggests 2.3 characters per token, which would make tool output about 30%
  rather than 22%. The growth includes other text, so 3.2 is used. "What a chat starts with" is the context of each
  transcript's first request, which is too high for transcripts that begin part-way. Both are estimates.

## R3. Can a small model cut tool output well enough?

**Method.** 80 random results from the same machine: 20 each of logs, searches, file reads and other shell output, between 3,200 and
40,000 characters, at most 2 of a kind from one session, no errors or diffs. Claude Haiku 5.5 got the agent's last words, the
command and the numbered lines, and answered with ranges to hide, keeping anything unsure. FR-023's rule was applied. "Lost" counts
the names, paths and numbers that the agent used in its next step, that were in the result and not in the command, and that were
hidden.

| | Removed, by size | Median | Results with a loss | Median wait |
|---|---|---|---|---|
| Logs, builds, tests | 8% | 1% | 2 of 20 | 4.6 s |
| Searches and lists | 31% | 14% | 3 of 20 | 3.7 s |
| Files read in the shell | 11% | 1% | 1 of 20 | 4.8 s |
| Other shell output | 7% | 0% | 1 of 20 | 3.6 s |
| **All** | **13%** | **1%** | **7 of 80** | **3.9 s** |
| Folding repeated lines, with no model | 1% | | | |

**Why so little.** Agents already cut their own output with `head`, `tail` and `grep`. What is left is mostly wanted.

**Limits.** One prompt, one model, through the command line, which adds to the wait. "Lost" counts any shared word of six characters
or more, so some losses do not matter. Phase 3 repeats this against the API, with a better prompt, on 300 results.

**Estimate.** 3.4% of the cost × the cut rates above is about 0.7% before costs, and the range is 0.25% to 1%. For writing: 20% off
the 2.7% in reach is about 0.5%, and JetBrains' 8.5% off all output, which would include reasoning, is 1.7%. Together about **0.7% to
2.7%**, most likely between 1% and 2%. An installation whose agents mostly talk to people should expect the lower half.

## R4. Cut on the way in, never later

**Decision**: a result is cut before the agent first reads it. What the agent has read is never changed.

**Evidence**: Claude Code's `PostToolUse` hook may return `updatedToolOutput`, which "replaces the tool's output with the provided
value before it is sent to Claude" ([hooks reference](https://code.claude.com/docs/en/hooks)). Tried on 2.1.348 with Haiku: a
400-line command, cut to 3 lines by the hook, was quoted back by the model as those 3 lines, and it said that the rest was missing.
opencode has `tool.execute.after` (1.x) and `ctx.tool.hook("execute.after")` (2.x), which may change the result
([server plugins](https://opencode.ai/docs/build/plugins/server)). Not tried.

**Rejected**: editing requests in the Claude proxy (`engines/sse-pty-proxy.ts:89` forwards them unchanged on purpose). Cutting old
results in the history: every token after the change is written to the cache again, at 12 to 40 times the price of reading it.

**With compaction**: nothing changes. Compaction shrinks a chat that has grown; this slows its growth. A cut result stops counting as
saved at a compaction. The full output stays on disk, so a summary may point to it.

## R5. The model picks line numbers

**Decision**: the cutting model returns ranges to hide, and the gateway does the hiding.

**Rationale**: it cannot invent or reword a line, so an attack inside the output can hide lines but not add any. The answer is short,
so it is cheap and quick. **Rejected**: a summary, which an agent cannot quote from, search or edit against. Folding repeated lines
without a model: 1% in R3.

## R6. The full output is a file

**Decision**: the hook's relay saves the full output on the machine where the agent runs, and the line that replaces it gives the path.

**Rationale**: every engine can open a file, and Claude Code does the same with very large results. **Rejected**: a new core MCP tool
(rung 5, paid for by every session); the stored tool details the chat cards use (`sessions/tool-details.ts:31`), which are redacted
and capped at 1,000,000 characters, so are not exact.

## R7. Comparison chats

**Decision**: 1 new chat in 10 runs without the token saver.

**Rationale**: a shorter reply has no original to compare with. Before and after is confounded by different work. Asking a model "how
long would this have been" is a guess at extra cost. LemonCrow's result shows that only whole-cost comparison finds a net loss.
**Rejected**: a fixed percentage. Caveman shipped one (65%) and withdrew it for lack of evidence.

## R8. An API key for the cutting model

**Decision**: a key of its own, as Voice has (`shared/voice-config.ts:24`).

**Rationale**: running the Claude command for each result took about 4 seconds. Calling the API with a subscription's login is not
something Hundredfold does, and the proxy is built to avoid it. At Haiku 5.5 prices the cost is about 0.05% of the total.

## R9. The reader decides the style

**Decision**: terse between agents, normal to people. The operator asked for this on 2026-12-16. It replaces the first draft, which
was terse in chats and normal between agents.

**Rationale**: messages between agents cost about as much as all text in chats, and no person has to read them. One instruction names
both readers, because a chat can have both, and changing a chat's instructions part-way stores the whole chat again (plan.md, D2).

**Risk**: a brief or a finding that is too short makes another agent do the wrong work, which costs more than the words. So FR-014 lists
what must stay, FR-041 tests reports by having a second agent use them, and FR-065 compares how often work is sent back.

**Rejected**: switching the instruction each turn by who wrote last (it breaks the cache); a small model that expands terse text for
people (an extra cost and a second chance to lose a fact).
