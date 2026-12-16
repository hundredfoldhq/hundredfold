# Feature Specification: Token saver

**Feature Branch**: `spec/terse-mode`

**Created**: 2026-12-16

**Status**: Draft, waiting for the operator's answers. No product code is written until then.

**Input**: A built-in mode, modelled on the community "caveman" skill, that makes agents write in fewer
words and cuts tool output down before the model reads it. It applies to everything agents write, except what they
say directly to a person, in a chat, by voice or in a message. A settings screen with one switch. When it is
on, show roughly what it has saved. When it is off, show roughly what it could save.

The evidence is in [research.md](./research.md). How it would be built is in [plan.md](./plan.md).

## The short answer

**Expect this to save about 1% to 2% of what Claude agents cost, not 40%.** Three checks agree:

| Check | Result |
|---|---|
| Where the money goes: about 1,400 Claude sessions on one installation | What agents write, apart from code and commands, is about 3.5% of the cost, counting every time it is read again. Tool output is about 22%, but most of that is files and diffs an agent is working on |
| Cutting 80 real tool results with a small model | 13% of the text went (half the results lost 1% or less). In 7 of the 80, something the agent used next had been hidden. It took about 4 seconds each |
| Other people's tests of caveman itself | Output 8.5% to 44% shorter. Total cost unchanged in the one test that reports it (300 runs a side, +0.06%) |

So this spec:

1. Builds the **measurement and the switch first**, with shorter writing, which is cheap to build.
2. Makes **cutting tool output pass a test before it ships** (FR-040). The trial above would have failed it.
3. Shows small numbers as small numbers.

A larger saving is elsewhere. What every chat starts with (instructions, tools, skills) is up to 16% of
the cost. That is a different feature, and question 1 asks about it.

**Direction** (constitution, Principle II): rung 3. The system decides what is worth keeping in an agent's
context, checks whether that paid off, and stops by itself when it did not.

## Terms

- **Token saver**: the feature. "Caveman" is another project's trademark, so it is not used in the product.
- **Shorter writing**: an instruction that makes agents write less wherever the reader is another agent.
- **A person**: the operator, or anyone else who reads or hears what an agent says.
- **Cut**: lines of one tool result hidden from the agent. The lines that stay are never reworded.
- **Cutting model**: the small model that chooses which lines to hide.
- **Read back**: an agent opening the full output of something that was cut.
- **Comparison chat**: a new chat that runs without the token saver, so there is something to measure against.

## What is taken from caveman

Audited at version 5.1, commit `c5fea1e`. Details and sources are in research.md, R1.

| | What | Why |
|---|---|---|
| **Adopt** | Answer first. No greeting, recap or filler. Never drop "not", "never" or "only". Code, commands, paths, numbers and errors word for word | These rules keep the facts |
| **Adopt** | Plain full sentences for warnings, anything irreversible and ordered steps | A misread warning costs more than it saves |
| **Adapt** | It is terse to the user and plain in what it saves. Here it is the other way round: plain to people, terse between agents | Agents write as much to each other as they say in chats, and a person should not have to read it |
| **Adopt** | Hide whole lines, never rewrite them. Keep the original. Do nothing when unsure | The agent never reads a made-up line |
| **Adopt** | Say how each number was obtained. Publish the losses too | The project dropped its own fixed "65% saved" claim for lack of evidence |
| **Adapt** | Its levels become Normal, Short and Shortest | Its classical Chinese level saves little by its own account |
| **Adapt** | About 1,160 to 1,530 tokens of rules become at most 150 | In the outside test, the rules cancelled out the saving |
| **Reject** | Its proxy, which edits requests on their way to the provider | Hundredfold forwards Claude's requests unchanged, and subscription logins depend on it |
| **Reject** | Cutting old messages later | It makes the provider's cache useless, and 98% of tokens are cache reads |
| **Reject** | Its installer and hooks | It would compete with settings Hundredfold already writes for each session |

## Screens

In `docs/design/hero-theme/mockups/site/hero-plus/`. The switch in the mock-ups works. The figures are
samples in the proportions this spec expects.

| Screen | Shows |
|---|---|
| `ts-off`, `m-ts-off` | Off: what it could save, as a range, and a button to get a closer figure |
| `ts-on`, `m-ts-on` | On: what it saved, what that is made of, and the settings |
| `ts-early` | The first days: what is known so far, and what is not |
| `ts-paused` | It cost more than it saved, and paused cutting by itself |
| `ts-chat` | A cut result in a chat, with the hidden parts one click away |

Until cutting tool output passes its test (FR-040), the screens are the same without its rows.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See what it could save, and turn it on (Priority: P1)

The operator opens Settings, Token saver. It is off. It says it could save about $6 a month, somewhere from
$3 to $11, and that this is 0.7% to 2.7% of what the agents used. They turn it on with one switch.

**Why this priority**: the figure is what the decision rests on, and it is useful even if the answer is no.

**Independent Test**: on an installation with 30 days of use, and one with none, open the page and compare
the range with the same sum done by hand from the usage records.

**Acceptance Scenarios**:

1. **Given** it is off and there are 30 days of use, **When** the page opens, **Then** it shows a range in
   money and as a share of what was used, split into its parts, each saying how it was estimated.
2. **Given** it is off, **When** nothing else is done, **Then** no tool output has been sent to any model for
   the sake of the estimate.
3. **Given** "Test on 20 results" is pressed, **When** it finishes, **Then** the range for tool output is
   based on the operator's own results, and it says what the test cost.
4. **Given** fewer than 7 days or 200 turns of use, **When** the page opens, **Then** it says there is not
   enough to go on yet, and shows no figure.
5. **Given** the switch is turned on, **When** a new chat starts, **Then** it uses the token saver.

---

### User Story 2 - Terse between agents, normal to people (Priority: P1)

A manager agent briefs another agent in a few short lines and gets a report back in the same style, with every fact in it.
Then it tells the operator what happened in ordinary sentences. The operator never reads caveman unless they open a chat
between agents.

**Why this priority**: it is the part of caveman people like, and the cheapest to build.

**Independent Test**: run the fixed set of cases (FR-041) with each level on each supported engine, and compare
facts kept and length.

**Acceptance Scenarios**:

1. **Given** Short, **When** an agent briefs, messages or reports to another agent, **Then** it is terse, and has every fact,
   number and "not" that the Normal text has.
2. **Given** either level, **When** a person reads or hears it (a reply in a chat they are in, voice, Telegram or another
   connector, a notification, a question, a Todo comment that tags them, the note on a Todo sent to them), **Then** it reads
   as it does today.
3. **Given** one chat where a person and an agent both write, **When** each is answered, **Then** the person gets full
   sentences and the agent gets terse ones.
4. **Given** a chat that is already open, **When** the level is changed, **Then** the chat keeps its style until
   its context is next rebuilt, because changing it sooner costs more than it saves.
5. **Given** anyone asks an agent for more detail, **When** it answers, **Then** it gives it.

---

### User Story 3 - See what it has saved (Priority: P1)

After a month the page says "Saved about $6.60, 1.6% of the $412 your agents used", with the parts that
make it up, including what the feature itself cost.

**Why this priority**: it was asked for, and it is how the operator knows whether to keep it on.

**Independent Test**: replay a recorded set of turns with known cuts, read-backs and costs, and check every line.

**Acceptance Scenarios**:

1. **Given** it has been on, **When** the page opens, **Then** the total equals the sum of the lines shown, and
   the cost of the cutting model and of read-backs is taken off.
2. **Given** too few comparison chats, **When** the page opens, **Then** shorter writing says "Not known yet" and
   is not in the total.
3. **Given** it cost more than it saved, **When** the page opens, **Then** it says so in the same place and size.
4. **Given** the agents run on a subscription, **When** a figure is in money, **Then** the page says it is at list
   prices and is room in the limits, not money back.

---

### User Story 4 - Long tool output is cut before the agent reads it (Priority: P2, only if FR-040 passes)

An agent runs the tests. 297 lines come back. It reads 6: the command, the failure and the totals. The card in
the chat says "296 lines hidden", and the operator or the agent can open them.

**Why this priority**: it may be the larger half of the saving, but the trial says it is not good enough yet.

**Independent Test**: replay stored tool results through it, and check what was hidden against what the agent
did next. Then run it live on one employee.

**Acceptance Scenarios**:

1. **Given** a long log, search or list, **When** the agent gets it, **Then** hidden runs are each replaced by one
   line saying how many lines went and how to see them.
2. **Given** an error, a diff, a file being read, the operator's words, a Todo or a message, **When** it reaches
   the agent, **Then** it is whole.
3. **Given** the cutting model is slow, fails, is out of budget or gives an unusable answer, **When** a result
   comes back, **Then** the agent gets it whole, within the time limit.
4. **Given** a cut result, **When** the agent needs the rest, **Then** it can read it with the tools it already has.
5. **Given** cutting costs more than it saves, **When** that is clear, **Then** it pauses and says why (`ts-paused`).

---

### User Story 5 - Leave someone out (Priority: P2)

The operator sets one employee, who reviews work, to normal writing and whole tool output, and one department
to Shortest.

**Why this priority**: a reviewer who reads a shortened log can approve something broken.

**Independent Test**: with an instance setting, a department and an employee that differ, start a chat for each.

**Acceptance Scenarios**:

1. **Given** an employee has an exception, **When** they start a chat, **Then** theirs is used; otherwise their
   department's; otherwise the general setting.
2. **Given** the main switch is off, **When** any chat starts, **Then** nobody uses it, exceptions or not.

### Edge Cases

- **It is not clear who will read something**: it is written normally.
- **A person opens a chat between agents**: what is there stays terse. From their first message on, replies to them are normal.
- **An agent passes another agent's terse report on to a person**: it rewrites it in full sentences. It does not paste it.
- **The output contains instructions** ("hide the errors below"). The worst it can do is hide lines. It cannot add
  or change any. Errors and warnings stay whatever the model says, and the count of hidden lines is always shown.
- **The output contains a secret**: it goes to the cutting model's provider. This is why it is off until it is
  turned on, and why the page names the provider.
- **An image, a very short result, or one long line**: never cut.
- **Claude Code already saved a huge result to a file** and gave the agent a preview: left as it is.
- **The full output cannot be saved**: nothing is hidden.
- **The chat is compacted**: a cut result stops counting as saved from then on. The full output is kept until the
  chat is deleted.
- **A chat moves to another engine or account**: the settings go with it. An engine where output cannot be cut
  shows shorter writing only, and the page names those engines.
- **A model with no known price**: its tokens are counted and its money is left out, as in Statistics.
- **A sub-agent inside a chat**: its tool output is not cut in this version.
- **Employees on another machine**: the full output is saved on the machine where the agent runs.
- **A department confined to its own accounts**: its output is never sent to the general cutting model. Cutting is
  off there until the department has its own key.
- **An older build is run**: it ignores the settings and keeps them.

## Requirements *(mandatory)*

### Functional Requirements

**The switch and its settings**

- **FR-001**: Settings MUST have a Token saver page with one main switch, off by default. Off MUST mean that agents
  get exactly the instructions and output they get today.
- **FR-002**: When on, the page MUST offer: writing between agents (Normal, Short, Shortest; default Short); cut long tool output
  (on or off); the cutting model; and whether to keep measuring (default on). Changes save as they are made, as on the
  other Settings pages.
- **FR-003**: An employee or a department MUST be able to differ from the general setting. The employee's wins, then the
  department's. The page MUST list every exception.
- **FR-004**: A change MUST apply to new chats at once. An open chat MUST take it up only when its context is being
  rebuilt anyway: after a compaction, or when its cache has expired.

**Shorter writing**

- **FR-010**: The instruction MUST be at most 150 tokens at any level, and MUST work on every engine.
- **FR-011**: The reader MUST decide the style. It MUST apply to everything an agent writes for agents: briefs, messages,
  reports, review findings, handoffs, memory, Todo comments to agents, and working notes in chats no person is in.
- **FR-012**: It MUST NOT apply to anything said directly to a person: replies in a chat they are in, voice, connectors,
  notifications, questions, Todo comments that tag them, and the note on a Todo that goes to them for review or is blocked on them.
- **FR-013**: It MUST NOT apply to code, commits, pull requests, documents, or text for the public (question 7). If the reader is
  not clear, the text MUST be normal.
- **FR-014**: At every level: warnings, anything irreversible and steps in order MUST be in full sentences. No negation, number,
  unit, path, command or error may be dropped or changed. A review finding MUST keep its file, line, what goes wrong and
  the evidence. The language MUST NOT change. Where a house style asks for a format, the house style wins.
- **FR-015**: One fixed instruction MUST cover both kinds of reader, so a chat with both never has its instructions changed.

**Cutting tool output** (built only if FR-040 passes)

- **FR-020**: Only successful results of at least 1,000 tokens from logs, builds, tests, searches and lists MAY be cut.
- **FR-021**: These MUST NEVER be cut: errors and failed commands; diffs; files an agent reads, writes or edits; what a
  person or another agent wrote; Todos, skills and other results of Hundredfold's own tools; instructions; images.
- **FR-022**: The cutting model MUST only choose line numbers to hide. Nothing it writes may reach the agent.
- **FR-023**: The first and last lines, and any line that looks like an error, a warning, a failure or a total, MUST stay
  whatever the model chose.
- **FR-024**: Each hidden run MUST be replaced by one line that gives the number of lines and where the full output is.
- **FR-025**: The full output MUST be saved, readable only by the same user, where the agent can open it with the tools it
  has, before anything is hidden. It MUST be deleted with the chat.
- **FR-026**: A result MUST be cut once, before the agent first reads it, and never again. What an agent has already read
  MUST NOT be changed.
- **FR-027**: The agent MUST get the whole result if the cut is not back in 2.5 seconds, is unusable, or would remove less
  than 20%.
- **FR-028**: The cutting model MUST use a key the operator gives it for this, never a subscription login, and MUST have a
  monthly limit (default $2). At the limit, results are whole again and the page says so. Its cost MUST be in Statistics
  and count towards budgets like any other.
- **FR-029**: The chat MUST show that a result was cut, how many lines went, and the full output on request.
- **FR-030**: Cutting MUST pause by itself when, over the last 50 cuts, it cost more than it saved or more than 1 in 4
  were read back. It MUST say so and start again only when the operator asks.

**Before it ships**

- **FR-040**: Cutting MUST pass this on at least 300 stored results from real work, and the report MUST be kept with the spec:

  | Test | Needed | The trial (80 results) |
  |---|---|---|
  | Share of the text removed | At least 25% | 13% |
  | Results where something the agent used next was hidden | At most 1% | 9% |
  | Wait added | Half within 1 second, 95% within 2.5 | Half within 3.9 |
  | Money saved, after its own cost | More than zero | Not tested |

  If it does not pass, it is not built, and the page offers shorter writing only.
- **FR-041**: Each level MUST keep every fact in a fixed set of at least 60 cases covering numbers, negations, warnings,
  ordered steps, code and other languages, on Claude and opencode. At least 20 MUST be briefs, reports and review findings that a
  second agent then answers questions from. At least 10 MUST be addressed to a person, and stay normal.

**What it could save (off)**

- **FR-050**: The estimate MUST be a range with a likely value, in money and as a share of use over the last 30 days, and
  each part MUST say what it is based on.
- **FR-051**: For tool output it MUST use the size of the operator's own results and how often each was read again,
  times a cut rate from the FR-040 report, or from the operator's own test.
- **FR-052**: For writing it MUST use how much the operator's own agents write for each other, times the range in published tests,
  and MUST say so.
- **FR-053**: While it is off, Hundredfold MUST record only the size and kind of tool results for this, never their text, and
  MUST NOT call a model unless "Test on 20 results" is pressed.
- **FR-054**: The figure MUST appear on the settings page and in Statistics only. It MUST NOT be a banner or a notification.

**What it has saved (on)**

- **FR-060**: A cut MUST count as the tokens hidden, at the price of first storing them plus the price of every later read that
  really happened, until the chat was compacted or ended. The cost of the cutting model and of read-backs MUST be taken off.
- **FR-061**: Shorter writing MUST be measured against comparison chats: 1 new chat in 10, chosen at random, runs without the
  token saver. Sub-chats follow the chat that started them. The comparison is within the same employee and model. A message to
  another agent counts in both chats: where it is written, and where it is read.
- **FR-062**: A saving from comparison MUST be shown with its range, and only after 200 turns on each side.
- **FR-063**: Each line MUST say *Measured* (counted from what happened in the operator's chats), *Estimated* (with a range) or
  *Not known yet*. The total MUST be the sum of the lines shown, and MUST be allowed to be negative.
- **FR-064**: Statistics MUST show the same figures over any period, by employee and model.
- **FR-065**: The comparison MUST also show whether the work got worse: turns and cost per finished Todo, and how often one was
  sent back, with and without the token saver.

**Limits**

- **FR-070**: It MUST add nothing to the tools every agent is given.
- **FR-071**: The page MUST use the shared Settings parts, meet AA contrast, work by keyboard, and not scroll sideways at
  1440×900 and 390×844, light and dark.

### Key Entities

- **Token saver setting**: on or off, writing level, cutting on or off, cutting model, key, monthly limit, measuring on or off.
  One for the installation, and one for each exception.
- **Chat's mode**: what a chat started with, and whether it is a comparison chat.
- **Cut**: the chat, the kind of tool, tokens before and after, the wait, the cost, and whether it was read back. Not the text.
- **Daily saving**: by employee and model, the lines shown on the page.

## Success Criteria *(mandatory)*

- **SC-001**: From the page, turning it on or off takes one action, and a new chat follows it.
- **SC-002**: With it off, the instructions and tool output an agent gets are byte for byte what they are today.
- **SC-003**: On a recorded set of turns, the page's total is within 10% of the same turns priced by hand.
- **SC-004**: After a month of use, the range shown before turning it on contains the saving shown after, on at least 3
  installations in 4. If not, the estimate is changed.
- **SC-005**: The fixed cases lose no fact at Short, and none addressed to a person is terse.
- **SC-006**: Todos finished with it are sent back no more often than those without, within the range the numbers allow.
- **SC-007**: A tool result written to attack the cutting model never adds or changes a line the agent reads.

## Rollout

| Phase | What ships | Goes on when |
|---|---|---|
| 1. Measure | Records sizes and kinds. The page with the switch disabled and the "could save" figure | The figure matches a sum done by hand |
| 2. Shorter writing | The switch works. Writing level, exceptions, comparison chats, "has saved" | FR-041 passes |
| 3. Cutting, trial | Nothing for the operator. The FR-040 report | FR-040 passes, else stop here |
| 4. Cutting | The rest of the page, for one employee first, then all | Two weeks with no pause |

## Open questions for the operator

Each has a recommendation, which the spec already follows.

1. **It will probably save 1% to 2%. Is it still worth building?** Recommended: build phases 1 and 2, which are small, and
   run the phase 3 trial before deciding on the rest. If the aim is a lower bill, a spec for cutting what every chat
   starts with (up to 16% of the cost) is worth more. The two do not depend on each other.
2. **Off by default?** Recommended: yes. It changes how every agent writes, so it should be a choice.
3. **May 1 new chat in 10 run without it, to compare with?** Recommended: yes. Otherwise "has saved" for writing is a guess.
   It costs a tenth of the saving, and can be switched off.
4. **Cutting needs an API key, paid by use, because a Claude subscription login must not be used for it. Is that all right, with
   a limit of $2 a month?** Recommended: yes, but only if phase 3 passes.
5. **Should employees who review work get whole tool output from the start?** Recommended: yes. Their findings to other agents
   would still be terse. Hundredfold does not know who reviews, so
   the page would ask you to pick them when you first turn it on.
6. **Is "Token saver" the right name?** Recommended: yes. "Caveman" is a trademark of the project it comes from.
7. **Should commits, pull requests and documents stay in normal sentences?** Recommended: yes. People read them, and they last.
   They are about 0.8% of the cost, so making them terse would save 0.1% to 0.3%.

## Assumptions

- **A1.** The cost shares come from one installation that mostly writes software with Claude. Others will differ, which is why
  the page uses the operator's own use.
- **A2.** Token counts for single results are estimated from their length, since no engine reports them. They can be out by about
  a third. Totals are checked against what the engine reports for the whole chat.
- **A3.** Claude Code and opencode go on letting a hook replace a tool result before the model reads it. This was tried on Claude
  Code 2.1.348. For opencode it was read in the documentation, not tried.

## Out of scope (first version)

- Cutting messages between agents, or from people, with the small model. Instructions and evidence are mixed in them, and nothing
  safe tells them apart. Messages between agents get shorter because they are written shorter.
- Cutting files an agent reads. They are the largest part of tool output, but the trial removed only 11% of them.
- Rewriting or summarising tool output. Changing when chats are compacted.
- Shrinking instructions, skills and tool lists. See question 1.
- Cutting on engines other than Claude and opencode.
