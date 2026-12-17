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

**Method.** Every Claude Code transcript changed in the last 14 days on one build machine: about 1,300 chats and 240 sub-agent runs, with
100,000 model requests between them. Costs are list prices from `shared/model-pricing.ts`. A tool result costs its first write to the cache plus one cache
read for each later request, up to a compaction or the end.

**Characters per token** were measured, not assumed. Where one large result was the only thing added between two requests (5,413 cases), the
context grew by one token for every 2.37 characters (middle half 2.24 to 2.50; medians of 2.28 to 2.41 for each kind below). Answers that are only prose
have 2.77 characters per token. An earlier draft used 3.2 and 4, which made tool output look smaller than it is (22%).

| Kind of token | Share of tokens | Share of cost |
|---|---|---|
| Cache reads | 97.8% | 46.5% |
| Cache writes | 1.8% | 33.1% |
| Output | 0.4% | 20.4% |

| What it was for | Share of cost |
|---|---|
| Tool output, all | 29.4% |
| … files read, at least 1,000 tokens | 15.9% |
| … diffs, at least 1,000 | 3.0% |
| … searches and lists, at least 1,000 | **2.6%** |
| … MCP tools, at least 1,000 (nearly all Hundredfold's own) | 2.2% |
| … builds, tests and logs, at least 1,000 | **0.7%** |
| … other shell output, at least 1,000 | 0.6% |
| … everything under 1,000, and errors | 4.5% |
| What agents write, apart from code and commands (below) | 5.0% |
| What a chat starts with, read on every request | up to 16% |

Writing, with the cost of writing it and of reading it again in the same chat:

| | Write | Read again | Total |
|---|---|---|---|
| Text in chats, to people and as working notes | 1.1% | 0.7% | 1.7% |
| Briefs and messages to other agents | 0.9% | 0.6% | 1.5% |
| Commits and pull requests | 0.4% | 0.3% | 0.7% |
| Documents | 0.2% | 0.2% | 0.4% |
| Memory | 0.2% | 0.2% | 0.4% |
| Todo text | 0.2% | 0.1% | 0.3% |
| For comparison: code, commands and other tool input | 7.2% | 6.6% | 13.8% |
| Reasoning, which transcripts do not show | 10.3% | | |

- **In reach of FR-011: about 2.7%, and 3.4% at most.** Messages to agents (1.5%), memory (0.4%), and text in agents' chats (0.85%). A further
  0.7% is in 74 chats that a person may have written in, which the records do not settle; the upper figure includes it. Left out: the engines' own
  sub-agents (0.1%), chats a person started (under 0.1%), and Todo text. A message is also read by the agent that gets it. That is not in
  the table, so the figure for messages is low.
- **In reach of FR-020: 3.3%** (the two bold rows, 6,473 results).
- A tool result of 1,000 tokens or more is read again 54 times on average, weighted by size (median 42). That, not its first reading, is most
  of its cost.
- **Limits.** "What a chat starts with" is the context of each transcript's first request, which is too high for transcripts that begin
  part-way. A command that reads a file and does something else counts as a file read.

## R3. Can a small model cut tool output well enough?

**Not yet.** Two trials, 80 real results each, with Claude Haiku 5.5. It got the agent's last words, the command and the numbered lines, and
answered with ranges to hide, keeping anything unsure. Results came from the same machine, at most 2 of a kind from one chat, no errors or diffs.

**First trial**: 20 each of logs, searches, file reads and other shell output. 13% removed. Its test for a lost fact looked only at the
agent's next step, and half the results were of kinds FR-021 or FR-020 rules out. It is kept only for file reads (11% removed), which are
out of scope.

**Second trial**: 40 logs, builds and tests, and 40 searches and lists, of at least 2,400 characters (about 1,000 tokens). All of FR-023's rule was
applied, totals included. A fact is *lost* if it was hidden, was nowhere else in the chat before or since, and the agent used it at any point up
to the next compaction or the end.

| | Removed, by size | Median | Lost in the next step | Lost before compaction |
|---|---|---|---|---|
| Logs, builds, tests | 13% | 0% | 0 of 40 | 0 of 40 |
| Searches and lists | 19% | 7% | 1 of 40 | 3 of 40 |
| All | 16% | 6% | 1 of 80 | 3 of 80 |
| **All, leaving out cuts under 20% (FR-027)** | **13%** | **0%** | **0 of 80** | **1 of 80** |
| Folding repeated lines, with no model (first trial) | 1% | | | |

**Per cut, not per result.** With the 20% floor only 21 of the 80 were cut, so that is 1 loss in 21 cuts (5%). FR-040 counts it that way: 1% of
all results would let 4% of the cuts lose something.

**The wait.** Half took over 3.6 seconds of API time, 5% over 8.6. Only 18 of 80 made FR-027's 2.5 seconds. This is the API time that the command
line reports, without its own start-up, so a direct call with the same prompt would take about as long. The answer itself is short. In a
check on 20 more results, 97% of what the model wrote was hidden reasoning, which the command line did not let us turn off. Phase 3 tries it low and off. **The 13% and the single loss came with
reasoning on, and nobody has measured how well the model cuts without it.**

**Why so little is removed.** Agents already cut their own output with `head`, `tail` and `grep`. What is left is mostly wanted.

**Limits.** One prompt, one model. A fact is any shared word of six characters or more, so some losses do not matter ("Outside", the one left
after the floor, is an ordinary word). In the other direction, a conclusion drawn from something *not* being there is not caught. 21 cuts
cannot show a rate of 1%; that is what the 300 are for.

**Failed commands cannot be cut at all on Claude Code.** A command that exits with an error fires a different hook, which cannot replace the
output: tried on 2.1.348, the model got all 400 lines. So a test run with a failure, the case people picture first, stays whole.

## R3a. What it adds up to

| | Sum | Share of cost |
|---|---|---|
| Writing, low | 2.7% in reach × 8.5% shorter, less the instruction (0.14%) | 0.1% |
| Writing, likely | 2.7% × 14% (from our own small try, see R9), less 0.14% | **0.2%** |
| Writing, high | 3.4% × 44%, less 0.14% | 1.4% |
| Cutting, as the trial went | 3.3% × 13%, less the model (0.1%) | 0.3% |
| Cutting, at FR-040's minimum | 3.3% × 25%, less 0.1% | 0.7% |

- Phases 1 and 2 alone: **about 0.2%**. With phase 4, if it just passes: **about 1%**.
- **Break-even**: below about 5% shorter, the instruction costs more than it saves (0.14% ÷ 2.7%).
- Cutting assumes that the wait is fixed, and that the model cuts as well once it is. With the trial's wait, three results in four would be handed over whole.
- Reasoning, code and commands are 24% of the cost and are not counted. Nothing we found shows that a terse style shortens them.
- An installation whose agents mostly talk to people should expect less.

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
so it is cheap. It gives no reasons: a reason would be its own words reaching the agent. **Rejected**: a summary, which an agent cannot quote from, search or edit against. Folding repeated lines
without a model: 1% in R3.

## R6. The full output is a file

**Decision**: the full output is saved on the machine where the agent runs, and the line that replaces it gives the path. The gateway keeps
a copy too, because directories on other machines are deleted after 7 idle days (`engines/remote-stage.ts:1040`).

**Rationale**: every engine can open a file, and Claude Code does the same with very large results. **Rejected**: a new core MCP tool
(rung 5, paid for by every session); the stored tool details the chat cards use (`sessions/tool-details.ts:31`), which are redacted
and capped at 1,000,000 characters, so are not exact.

## R7. Comparison chats

**Decision**: 1 new chat in 10 runs without the token saver. What is compared is how long each text is, kind by kind.

**Rationale**: a text that was written short has no longer original to compare with. Before and after is confounded by different work. Asking a model "how
long would this have been" is a guess at extra cost. LemonCrow's result shows that only whole-cost comparison finds a net loss.
**Rejected**: a fixed percentage. Caveman shipped one (65%) and withdrew it for lack of evidence.

**How much it can show.** We took 1,437 real chats (11,000 turns), joined each to the chat that started it (825 top chats), and put 1 top chat in
10 in a comparison group, with nothing different about the groups, 800 times over. This is how different they looked:

| Turns in all | Length of each text, by kind: 80% of the time | 95% of the time | Turns in comparison chats, 80% of the time |
|---|---|---|---|
| 2,000 | −18% to +25% | −28% to +71% | 20 to 559 |
| 5,000 | −15% to +15% | −23% to +21% | 69 to 1,164 |
| 10,000 | −11% to +11% | −17% to +15% | 250 to 2,995 |

- Text that really is 14% shorter (R3a) would show as anything from 34% shorter to 4% longer at 5,000 turns, and 29% to 1% shorter at 10,000. So a saving
  of the likely size takes nearer 10,000 turns to show. Text 20% shorter would show sometimes, not always, at 5,000.
- FR-062 asks for 5,000 as a minimum. The rule that the range must leave out zero is what protects the page.
- The spread is wide because work comes in large trees: the ten largest hold 64% of the turns.
- **95%, once a week**: with an 80% range, 1 installation in 5 would be shown a difference that is not there, and more if it were checked on every visit.
- **Everything written in a turn**, which an earlier draft compared, is far worse: −24% to +47% at 2,000 turns for 80% of the time, even split by chat.
- **Comparing half of the chats** is little better (−14% to +17% at 5,000) and costs half the saving.
- **Splitting by single chat** is tighter (−13% to +22% at 5,000). Rejected: a terse brief that sends a sub-chat wrong would then count against either group,
  and that is the harm FR-065 is there to catch.
- It does not see agents writing *more* texts, or work getting longer. FR-065 looks for that, but whole-cost comparison is as noisy as the per-turn
  one, so it can only catch something large.

## R8. An API key for the cutting model

**Decision**: a key of its own, as Voice has (`shared/voice-config.ts:24`).

**Rationale**: calling the API with a subscription's login is not something Hundredfold does, and the proxy is built to avoid it. Running the
Claude command for each result is slow, and does not let us turn reasoning off. At Haiku 5.5 prices the cost is about 0.1% of the total.

**Its own name, and no default**: while `ANTHROPIC_API_KEY` is in the gateway's environment, the status check on the default Claude login reports it as
working without reading the login file (`shared/claude-auth.ts:136`), so an expired login would go unnoticed. Agents themselves never get that variable. The
new one has to be kept from them too, as the voice keys are (`shared/child-env.ts:63`).

## R9. Where the text goes decides the style

**Decision**: terse between agents, normal to people. The operator asked for this on 2026-12-16. It replaces the first draft, which
was terse in chats and normal between agents.

**Rationale**: messages between agents cost about as much as all text in chats, and no person has to read them. One instruction names
both readers, because a chat can have both, and changing a chat's instructions part-way stores the whole chat again (plan.md, D2).

**Not by who wrote last.** When an agent reports back to a manager, the last message is an agent's, but what the manager writes next appears in
the operator's chat. So everything in a person's chat is normal.

**An agent must be told who started its chat.** Of 1,340 chats, only 9 open with the mark that messages from agents carry: a brief arrives as plain
text, and the chat is labelled as if a person had opened it. Without FR-016 a delegated agent would have to guess, and would write its report normally.

**The draft instruction** (Short, 379 tokens, after the line that says who started the chat):

> **Writing to agents and to people**
>
> Write tersely where only agents read, normally wherever a person might.
>
> Terse: messages and briefs you send to agents with a tool; memory; and everything in this chat if it was not started by a person, until a person
> writes in it. Messages from agents and from Hundredfold start with a mark such as 📨 or 📩. After the opening brief, one without a mark is from
> a person.
>
> Normal: everything in a chat a person started or has written in, even when you answer an agent there; voice, connectors, notifications, questions,
> Todos; code, commits, pull requests, documents, public text; warnings, anything irreversible, steps in order; and whenever unsure.
>
> Terse means the answer first, no greeting, recap or filler. Never drop or change: not, never, only; if, unless; numbers, names, ids, paths,
> commands, errors; how sure you are; who decided what. Quote a person.
>
> A brief keeps the outcome, how it is accepted, the limits, and to report back to you. A finding keeps the verdict and commit, file and line, what
> goes wrong, how to reproduce it, whether it blocks, the fix, and what was not checked. A memory must make sense alone.

**Two tries**: 6 made-up cases, 3 runs each, with and without it, on Claude Sonnet 5.5. Every chat was told who started it. The first try was of an earlier
wording (399 tokens). It told 2 of 3 agents to report to "the person in this chat", who is not in theirs, so that rule was rewritten. Average words:

| Case | For | First: without | With | Second: without | With |
|---|---|---|---|---|---|
| Report in an agents' chat | Agent | 205 | 81 | 193 | 89 |
| Review findings in an agents' chat | Agent | 136 | 76 | 147 | 90 |
| Opening brief to another agent | Agent | not counted | | 34 | 54 |
| Go-ahead to another agent | Agent | 71 | 64 | 76 | 79 |
| Memory | Agent | 72 | 73 | 76 | 71 |
| Question answered in a person's chat | Person | 237 | 211 | 237 | 230 |
| What the manager then says, after an agent's report | Person | 101 | 123 | 100 | 116 |
| A person joins an agents' chat | Person | 274 | 312 | 308 | 274 |

- The style followed where the text went in every answer we read: all 18 with the first wording, and the 9 for people with the second.
- **No fact was lost**, with each text checked by itself. The go-ahead left out some of what the other agent had just reported, as often without the
  instruction as with it (9 of 213 facts both ways in the first try, 8 without and 7 with in the second).
- Opening briefs got longer, not shorter: without the instruction they left out what to report and what was not known. In the second try all three
  said to report back to the sender.
- Only reports and findings got shorter. With the shares in R2, the first try comes to about 22% off and the second to about 14%. R3a uses
  14%, because it comes from the wording proposed here. Counting the opening briefs as messages would make it about 4%, below break-even. They are
  34-word briefs on made-up cases, too small to rest the estimate on, but it is a warning: if real briefs grow like that, this saves nothing.
- The wording is not finished. FR-041 is the real test.

**Risk**: a brief or a finding that is too short makes another agent do the wrong work, which costs more than the words. So FR-014 lists
what must stay, FR-041 has a second agent use the text, and FR-065 compares how often work is sent back.

**Rejected**: switching the instruction each turn by who wrote last (it breaks the cache, and is the wrong test); a small model that expands terse
text for people (an extra cost and a second chance to lose a fact).

## R10. An instruction, not a skill

**Decision**: the rules are one section of the instructions Hundredfold already builds for each chat (`sessions/context.ts:196`).

**Rationale**

| | Section of the instructions | Installable skill |
|---|---|---|
| Always in force | Yes | Only once the agent decides to load it. Caveman needs two extra hooks for that |
| Every engine | Yes, the same text | Each engine loads skills its own way |
| One switch, with exceptions for employees and departments | Yes | Skills are shared by the installation |
| Cost | At most 400 tokens on each request | Its name and description on each request, and the whole skill once it is loaded (1,160 to 1,530 tokens for caveman's) |
| Can be compared | Yes: the gateway knows which chats had it | No: whether it was loaded depends on the work |

**What is lost**: an operator cannot edit the wording as they can a skill. They can still install caveman itself, with the token saver off.
