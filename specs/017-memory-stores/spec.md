# Feature Specification: Memory Stores and the Memory Page

**Feature Branch**: `spec/memory-stores` (built on `feat/memory-stores`)

**Created**: 2026-12-15

**Status**: Approved 2026-12-29, brought up to date with `main` the same day

**Input**: Memory becomes a gateway feature. The gateway decides which memory store each session
may read and write, holds the only credential to the memory backend, refuses cross-store
writes, tells every session how its memory routing works, and gives people a Memory page to
search and manage memory.

## Why this matters *(constitution Principle II)*

**Rung 3.** Agents that share one memory bank mix what they learn: a fact from one department
surfaces in another's work, and a personal fact told to a coordinator is readable by everyone.
Today the operator closes that loop by hand, by telling each agent where to write and by
cleaning up after it. This moves the routing decision to the system, and gives the operator a
page on which every write, and every refused one, can be audited.

It also removes a rung-4 blind spot: nobody can currently see what the company remembers.

## Words used here

- **Store**: one separated set of memory entries. There is a *company* store, one *board store*
  per department (a board is a department), and one *personal store* per user (the store of
  their personal board).
- **Private store**: the store of a private board, personal boards included.
- **Entry**: one remembered text, with who wrote it, when, from which session and Todo, and its
  kind (`fact` or `log`).
- **Write store**: the one store a session writes to unless it names another it may use.
- **Marked session**: a session that carries a private board's mark, because it has received private
  content or was started on one (spec 013, FR-078).
- **Held session**: a board member's own agent, or a calendar scheduler run. It has a short list of tools
  and no shell (spec 013).
- **Deposit**: a write into a personal store by a session that cannot read it.
- **Person a session acts for**: spec 013's session requester.

## Clarifications

### Session 2026-12-15

The operator's recommendations were adopted as decisions (they can still be changed):

- Q: Which store does a session of an open department write to by default? → A: its
  department's. Company only when the session asks for it.
- Q: Which backend? → A: an adapter, with mem0 first. A built-in store may come later.
- Q: Are pinned entries put into each session by scope? → A: yes, in the last phase.
- Q: Can a connector message be routed to a named employee? → A: yes, in phase 3.
- Q: Does the private mark travel with a reply, or is the reply withheld? → A: it travels.
  Spec 013 already builds this; this feature reuses it.

### Session 2026-12-31

- Q: Where may an agent in a chat app use private memory? → A: only in a one-to-one chat with the operator, from the account
  the settings name as theirs. Groups, and anyone else the connector lets in, get none. The operator can also reach their own
  personal agents there (FR-048 to FR-053). This settles plan Q5.

### Session 2026-12-29

Projects (spec 018) and private boards (spec 013) are on `main`, and the operator approved the build.

- Q: Does a project get a store of its own? → A: no. Whoever sees a department sees its projects, so
  it would protect nothing and would hide what the department knows. Entries show their project,
  recall favours the session's own, and the page filters by it.
- Q: What does the mark stop? → A (confirmed 2026-12-30): only memory writes outside the private store. On `main` a mark
  decides who reads a session and holds back no write, message or delegation. Company and
  department memory is different: other agents recall it later without asking.
- Q: May an entry be deleted for good? → A: yes, from the archive only (FR-047).
- Q: Members do not see company memory on the page, but an agent they talk to recalls it. Keep?
  → A: yes, as for company notes, and the documentation says so.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A session remembers in the right place (Priority: P1)

An agent working on a department's Todo saves what it learned and later sessions on that
department find it. It never chose where to save: the gateway did, and said so. A session
elsewhere does not find it.

**Why this priority**: this is the feature. Everything else manages what this produces.

**Independent Test**: two departments, one session on each, one unique fact written by each.
Each session recalls its own fact and the company's, never the other's.

**Acceptance Scenarios**:

1. **Given** a session dispatched on a Todo of board A, **When** it writes a memory without
   naming a store, **Then** it lands in A's store and the result names that store.
2. **Given** an employee of department B delegated a Todo on board A, **When** it writes,
   **Then** the entry lands in A's store, because the Todo's board comes before the employee's
   department.
3. **Given** that session is later linked to another Todo on board C, **When** it writes,
   **Then** the entry still lands in A's store.
4. **Given** a session with no Todo and no employee, **When** it writes, **Then** the entry
   lands in the company store.
5. **Given** a session on board A, **When** it recalls or writes naming board B's store,
   **Then** it is refused, told which stores it may use, and the refusal appears in Activity.
6. **Given** a session on board A, **When** it writes naming the company store, **Then** the
   entry lands there.

---

### User Story 2 - Every session is told how its memory works (Priority: P1)

A session starts knowing which store it writes to and why, what it recalls, and what it may
name. The operator does not write or maintain those rules in any instructions file.

**Why this priority**: an agent that does not know the rule retries refused writes or files
facts in notes instead.

**Independent Test**: start one session on each engine; its instructions hold a Memory section
that matches what `GET /api/memory/scope` answers for it.

**Acceptance Scenarios**:

1. **Given** sessions on a Claude engine and an opencode engine, **When** they start, **Then**
   each one's instructions name its write store and the rule that chose it.
2. **Given** a private store the session may not read, **When** its Memory section is built,
   **Then** nothing in it names, counts or hints at that store.
3. **Given** a running session whose memory rules change, **When** its next turn starts,
   **Then** that turn tells it what changed, on every engine.

---

### User Story 3 - See and manage what is remembered (Priority: P2)

The operator opens Memory, searches every store they can read, opens an entry to see its text,
its history and where it came from, corrects it, archives what is wrong and restores what was
archived too soon. Activity shows recent writes and every refused one.

**Why this priority**: routing that nobody can check is a black box (Principle II).

**Independent Test**: seed entries in two stores, then search, filter, edit, archive and
restore them in the page, on desktop and phone.

**Acceptance Scenarios**:

1. **Given** entries in several stores, **When** the operator searches all stores, **Then**
   results show their store and can be filtered by kind, writer, date, strength, and source
   Todo or session.
2. **Given** an entry written by a session, **When** its drawer opens, **Then** it shows the
   writer, session, Todo, dates, strength and every change made to it.
3. **Given** a user who belongs to one board, **When** they open Memory, **Then** they see that
   board's store and their own, and no sign of any other.
4. **Given** an archived entry, **When** it is restored, **Then** it keeps its id, history and
   store and is found by recall again.

---

### User Story 4 - A personal store that stays personal (Priority: P2)

A user keeps personal facts in a store only they read. Their own agents work with it (spec
013), and nobody else's. A session that reads it can no longer save to shared memory, and neither can a session it
replies to.

**Why this priority**: it is what makes it safe to tell an agent something personal.

**Independent Test**: a session that may read a personal store reads it, then tries to save to the
company store and to a department's. Each is refused and recorded.

**Acceptance Scenarios**:

1. **Given** a session that may read a personal store, **When** it recalls without naming it,
   **Then** nothing from that store is returned and the session is not marked.
2. **Given** the same session, **When** it recalls naming that store, **Then** the results are
   labelled private, the session is marked, and its next turn says so.
3. **Given** a marked session, **When** it writes without naming a store, **Then** the entry
   lands in the private store.
4. **Given** a marked session, **When** it saves to the company store or a department's, **Then**
   it is refused with the reason and the refusal appears in Activity. Its notes, messages and
   delegations are as spec 013 leaves them.
5. **Given** a marked session that replies to the session that asked, **When** the reply
   arrives, **Then** the receiving session is marked too and told so.
   (Not for the personal board's own mark when a person's own agent replies: spec 013 does not hand
   that one on.)
6. **Given** a session with no right to read a personal store, **When** it names that store,
   **Then** the answer is the same as for a store that does not exist.
7. **Given** a person's own agent, **When** it recalls without naming a store, **Then** it gets its
   person's personal store too, because its sessions carry that mark from their first moment.

---

### User Story 5 - File a personal fact without reading the store (Priority: P2)

A coordinator is told something personal. It files it in that person's store, learns nothing
about what is already there, and carries on with shared work.

**Independent Test**: deposit a fact the store already holds; compare the result, and the
store, with a deposit into an empty store.

**Acceptance Scenarios**:

1. **Given** a session acting for a user, **When** it writes to `personal`, **Then** the result
   is an id and "stored" and nothing else, and the session is not marked.
2. **Given** a store that already holds the same fact, **When** it is deposited again, **Then**
   the result has the same shape and no existing entry changes.
3. **Given** a session acting for nobody (cron, hook or board-walk work), **When** it writes to
   `personal`, **Then** it is refused.

---

### User Story 6 - Reach a named employee from a connector (Priority: P3)

A user sends a request from their phone to the agent it is for, without it passing through a shared
coordinator session. Telegram only for now. The operator may name one of their own agents, who alone read their personal store,
from their own one-to-one chat (FR-051); everywhere else those are refused.

**Acceptance Scenarios**:

1. **Given** a connector with no fixed employee, **When** a message starts with `@<employee>`,
   **Then** that employee's own session for that chat receives it, not the coordinator's.
2. **Given** an answer from that employee in the chat, **When** the user replies to it with the
   connector's reply feature, **Then** the reply goes to the same employee.
3. **Given** a name that is no employee, or one who cannot be reached by a connector, **When**
   a message starts with it, **Then** the user is told and no session receives it.
4. **Given** an answer from one employee, **When** the user replies to it with a message that starts
   with another's `@<employee>`, **Then** the one typed receives it, or the user is told it cannot be
   reached.
5. **Given** something an employee posted to the chat by itself or from a cron job, **When** the user
   replies to it, **Then** that employee receives the reply with the text it answers.
6. **Given** an addressed employee, **When** its session answers, **Then** the answer is headed by its
   display name, and a reply to it gives the employee the answer without that line.

---

### User Story 7 - Sort an existing bank into stores (Priority: P3)

An operator with one shared memory bank brings it in, previews a bulk move of entries to the
stores they belong in, runs it, and works through suggestions in the Review tab.

**Acceptance Scenarios**:

1. **Given** an export of an existing bank with strengths and archived entries, **When** it is
   adopted, **Then** every entry keeps its id, strength, recall count and archived state.
2. **Given** a bulk move with dry run on, **When** it is sent, **Then** it answers what would
   move and changes nothing.
3. **Given** suggested moves, flagged personal-looking entries and duplicate deposits,
   **When** the viewer selects several, **Then** they accept, change or reject them in one go.

---

### User Story 8 - Pinned entries are always in front of a session (Priority: P3)

Entries pinned in a store are in the instructions of every session that recalls that store by
default, replacing state files read by hand.

**Acceptance Scenarios**:

1. **Given** an entry pinned in board A's store, **When** a session on A starts, **Then** its
   instructions contain it; a session on B does not.
2. **Given** an entry pinned in a private store, **When** any unmarked session starts, **Then**
   its instructions do not contain it.
3. **Given** a session that is not marked, **When** it pins an entry of the store it writes to, or
   unpins one a session pinned there, **Then** it is done and Activity shows it; in any other
   store it is refused.
4. **Given** an entry a person pinned, **When** a session asks to unpin, edit or archive it,
   **Then** it is refused.

### Edge Cases

- **The backend is down.** Writes succeed and are indexed later. Recall answers from a
  word search and says it is degraded. Nothing is lost.
- **A project is named as a store** (`support:website`). It is no store: refused as any other name
  that is not one.
- **An entry's Todo moves to another project.** The entry shows the new one: the project is read
  from the Todo, not kept.
- **The backend answers without a credential.** The gateway sends it nothing and reports it,
  since anyone who can reach it could read every store.
- **A caller sends only the gateway's bearer token.** It is refused: every session's shell holds
  that token, so it says nothing about who is asking.
- **The session's Todo moves to another board.** The session never gets another store: it keeps the
  store of the board the Todo was on when the session started, whoever moved it. Otherwise a session
  could choose its own store by assigning its Todo to another department's agent. A new session on
  the Todo gets the new board. If the Todo's board is private now, or the one it started on is, the
  session has no memory (a private store's rules once those are built).
- **The Todo is deleted.** The session keeps the board it started on.
- **The Todo moves while memory is off, or before the feature.** A session not pinned as its first
  turn started takes no store from its Todo, moved or not: the next rule applies.
- **The department a session started in is archived.** Its writes that name no store are refused until
  a new session is started; it may still name `company`.
- **A session carries marks of two private boards.** Its write goes to the one whose every reader
  may read the other too, and to the one it was marked with first when both fit. With no such store
  it has no write store: writes are refused, and recall
  covers what FR-008 gives it.
- **A non-member's session is marked by a reply it received.** It may not read the store (FR-005b);
  everything it is told says "a private store".
- **Someone turns memory on before adopting their bank.** Adoption can come later: entries
  written meanwhile are indexed again beside the adopted ones.
- **A board is made private, or stops being private.** Its store follows on the next request.
- **A department is archived.** Its store is readable on the page and takes no new writes.
- **A user's account is disabled or deleted.** Nobody deposits into their store or moves an entry into it, and their
  own account reads nothing; other members of the board still read it (FR-005b).
- **A refused write names a private store.** Activity shows that name only to someone who may
  read that store. The refused text is never recorded.
- **Two people edit one entry.** The second is told it changed and shown the current text.
- **An entry is too long.** Refused with the limit; agents are told to write one fact each.

## Requirements *(mandatory)*

### Functional Requirements

**Stores**

- **FR-001**: There MUST be one company store, one store per department, and one personal store
  per user, which is the store of the personal board of spec 013. A store comes into being the
  first time it is needed.
- **FR-002**: Every entry MUST belong to exactly one store. The gateway's own record decides
  which, never the backend's.
- **FR-003**: A private board's store MUST be readable only by that board's members as spec 013
  FR-073 defines them. A personal store is read by its person and that person's own agents. A
  grant made on a personal board before those agents existed still counts.

**Which store a session uses**

- **FR-004**: The gateway MUST resolve a session's write store by the first rule that applies:
  1. *private mark*: the session is marked: the private store it is marked with, whether or not
     it may read that store;
  2. *department scope*: it is a scoped session: its department's;
  3. *Todo*: it was dispatched or delegated to execute a Todo: the store of the board that Todo was
     on when the session started;
  4. *employee*: it has an employee: their department's;
  5. *default*: company.
- **FR-005**: The Todo of rule 3 MUST be the one the session started on. Todos linked later, by
  any route, do not count, and a session not pinned as its first turn started takes no store from its
  Todo at all. A Todo on the company board gives the company store. The plan states
  the answer for every way a Todo is linked (§3.1).
- **FR-005a**: Where rule 3 or 4 gives a private store the session may not read, the rule does not
  apply and the next one is tried. Where rules 2 to 4 give a private store the session may read,
  it is the write store, its unmarked writes are deposits (FR-014), and it is not recalled until
  the session names it. A session on a private board's Todo is marked from its first turn, so rule 1
  applies to it instead.
- **FR-005b**: A mark MUST only ever restrict. Whether a session may read a private store is always
  and only spec 013's membership answer. A marked session that is not a member writes to that
  store by deposit, never recalls from it, and is never told its name.
- **FR-005c**: Rule 3 MUST NOT give a dedicated department's store: only that department's own agents may
  hold its Todos, and rule 2 gives them its store. No other session can be started on such a Todo, so
  one that did started before the department was made dedicated, or its agent has since left it. It has
  no memory, rather than the next rule's store, which would file the department's work elsewhere. It is
  asked live, so it applies as soon as a department is made dedicated.
- **FR-006**: Every result of a write that is not a deposit MUST name the store it used.
- **FR-007**: A session MAY name a store. An unmarked session may name its own write store, the
  company store, a private store it is a member of, and `personal` to deposit (FR-012). Naming
  anything else MUST be refused, with the same answer whether that store exists or not.

**Recall and the private mark**

- **FR-008**: Recall that names no store MUST cover the company store, the store rules 2 to 5 give
  the session when it is not private, and, for a marked session, the private stores it is marked
  with and may read. Nothing else.
- **FR-009**: A private store MUST be read only by a member, and only when the request names it or
  the session already carries its mark. That read MUST mark the session, using spec 013's mark
  (FR-078); no second mark may exist.
- **FR-010**: Results from a private store MUST be labelled private and carry spec 013's notice
  (FR-077).
- **FR-011**: A reply, message, spawn or delegation from a marked session MUST mark the session
  that receives it, by spec 013's own rule and code, its exception for a person's own agent included.

**Deposits**

- **FR-012**: A session acting for a user MUST be able to write into that user's personal store
  without being able to read it and without being marked. A session that acts for a user on one
  board only may deposit too. The first deposit creates the personal board if there is none yet.
- **FR-013**: A deposit MUST reveal nothing about the store. Its result is an id and "stored".
  It MUST be stored as given, without extraction, comparison or merging. It MUST NOT change or
  remove any entry. Its result and its path MUST be the same whatever the store holds.
- **FR-014**: A write into a private store by a session that is not marked with it MUST be
  handled as a deposit even where the session is entitled to read the store.

**Enforcement**

- **FR-015**: A marked session MUST be refused every memory write outside its private store: new
  entries, edits, archiving and suggestions. The mark refuses nothing else.
- **FR-015a**: A held session MUST NOT use memory: it has no memory tool and its requests are
  refused.
- **FR-016**: Every refused memory request MUST be recorded with who, when, what kind of request, and which rule. It MUST NOT record the text. A
  request by id for an entry in a store the caller may not use is answered as not found and
  recorded as refused.
- **FR-017**: The gateway MUST hold the only credential to the backend. It MUST NOT appear in a
  session's environment, instructions, tool results, logs, or the configuration API's answers.
- **FR-018**: The gateway MUST refuse to use a backend that answers requests without a
  credential.
- **FR-019**: Memory requests MUST come from an identified session or a signed-in person. The
  gateway's shared bearer token alone MUST be refused, and the refusal MUST say how a command
  line tool identifies its session.

**Instructions**

- **FR-020**: Every session, on every engine, scoped or not, MUST get a generated Memory section
  in its instructions that states: its write store and the rule that chose it; the stores it
  recalls by default; the private stores it may name and that reading one marks it; the deposit,
  when it acts for someone; and, when either of those applies, what is refused once it is marked.
- **FR-021**: The section MUST NOT reveal a private store the session may not read.
- **FR-022**: When a session's memory rules change after it started, its next turn MUST say so
  on every engine. A notice is owed when where the session writes, what it recalls by default,
  its mark, or whether it may name company changes; not when only the list of other private
  stores it may name does. A refusal for the mark MUST repeat the reason. A private store the
  session may no longer read is refused as if it did not exist. A slash command's turn is left
  as written, and the turn after it carries the notice.
- **FR-023**: The product documentation MUST describe the routing in full and say what is
  enforced and what is instruction only.

**Lifecycle**

- **FR-023a**: An entry MUST show the project of the Todo it came from, read live. Recall MUST
  favour entries whose project is the one the session's Todo of rule 3 is in, and MUST NOT leave an entry
  out for its project. Projects decide nothing about who may read or write.
- **FR-024**: Hundredfold MUST own strength and decay, archive and restore, pinning, and store
  membership, independently of the backend.
- **FR-025**: An entry's strength MUST fall with time since it was last recalled by a session,
  edited or restored, more slowly the more often it has been recalled, and more slowly for
  facts than for logs. Being found by a person in the page MUST NOT change it.
- **FR-026**: An entry whose strength falls below a fixed floor MUST be archived automatically.
  Pinned entries never are. Archived entries are not recalled.
- **FR-027**: Restore MUST bring an entry back with its id, history and store.
- **FR-028**: An entry MUST keep its id for life: through edits, moves, archive and restore.
- **FR-028a**: Where an entry was before it moved, and the Todo, session and project it came from, MUST be
  shown only to those who may read them, in every answer. A session is shown what is on a private board
  only when it already carries that board's mark: a recall that names no private store never marks one. A filter or a count MUST treat what is hidden
  as absent.
- **FR-029**: Every change to an entry MUST be in its history, with who made it and the text
  before and after.
- **FR-030**: An existing bank MUST be adoptable from an export file, keeping each entry's id,
  strength, recall count and archived state. Adoption MUST have a dry run and be safe to repeat.

**Agent surface**

- **FR-031**: Agents MUST have one memory tool, offered only where memory is on. It covers
  recall, write, edit and archive. It MUST work for scoped sessions.
- **FR-032**: The same operations MUST be available over HTTP to a command line tool run in a
  session's shell, with that session's rules applied.
- **FR-033**: A session MAY edit or archive entries only in the store it writes to, or in the
  company store. It MUST NOT move entries. An entry in a private store is reachable by its id only
  to a session that is marked with that store and may read it; to any other session that id is not
  found.

**State files**

- **FR-034**: A session's note tools MUST refuse writes to another department's folder and to
  another employee's file, for open departments as already for scoped ones. Reading is
  unchanged. An employee's files are `knowledge/employees/<name>.md` and the folder `<name>/` beside it; the
  rest of `knowledge/employees/` is closed to other employees' sessions. A session with no employee, the
  coordinator's chat among them, keeps what it may write today. This applies only where
  memory is on.
- **FR-035**: In the last phase, pinned entries MUST be put in the instructions of sessions by
  scope, within a fixed size, with a note when some were left out. From then a session that is
  not marked MAY pin in the store it writes to, and unpin there what a session pinned; a
  person's pin is a person's to remove. A move to another store takes a pin off.

**Connector routing**

- **FR-036**: A Telegram connector's message MUST be routable to a named employee by starting it
  with `@<employee>`, or by replying to a message that employee sent. Nothing else about the message
  decides where it goes. It is a setting of each Telegram connector, `addressEmployees`, off by
  default. On another connector it has no effect and is reported as a config problem.
  - A typed `@<employee>` wins over a reply. One that cannot be reached is refused; the message does
    not fall back to the employee replied to.
  - A message an employee sent is any the gateway sent into the chat for them: answers, follow-ups,
    command answers, `send_connector_message` and cron deliveries. The sender comes from what the
    gateway recorded on sending, by chat and message id, every part of a long answer included. The
    record is bounded per chat. A reply to anything else, or to a message with no record, is routed
    as before. The employee is given the text of the message replied to.
  - The text given with a reply is a hand-over, as when one session messages another. What is kept of a
    sent message includes the private boards its session handed on when it was sent (spec 013's rule,
    with its exception for a person's own agent), for every way an employee's message is sent and every
    part of a long one. The session given the text MUST be marked with those boards before its turn
    starts. A command quotes nothing, so it marks nothing, and the answer to `/new` carries nothing.
  - When those boards could not be read as the message was sent, or the mark cannot be recorded, the
    text MUST be left out. The user's own words are still delivered.
  - An answer goes to the chat it was asked in, private content included. Nothing holds it back.
  - A message starting with the bot's own @username is not an address, the whole name compared
    ignoring case, even where an employee shares it. Every other `@name` at the start is one.
  - An employee who cannot be reached is answered in the same words as an unknown name. A refused
    reply names nobody, since its sender typed no name.
  - A chat's own session records no sender, even where it still carries the employee its connector
    was once bound to. A record belongs to the bot that sent the message.
  - An addressed employee's session stays theirs for that chat when `/new` has replaced it or it is
    duplicated: what it still sends there is recorded and headed as below.
  - When who a message is for cannot be found out, the chat is told it was not delivered. An album is
    decided as one, and only refused for this when no part's reply could be looked up.
  - What an addressed employee's session answers in the chat (turn answers, follow-ups, command
    answers) MUST start with its display name on a line of its own, on the first message only of an
    answer sent in several. It is added on sending, so it is in no transcript, escaped for the
    message's formatting, kept to one line and within the length limit, and left out of the text
    given with a reply. The main assistant's answers, `send_connector_message` and cron deliveries
    are not labelled. With the setting off or the connector bound, messages are unchanged.

**Chat apps**

- **FR-048**: In a chat app, a private store MUST be read only in the operator's own one-to-one chat: from the account the
  connector's `operatorId` names, or WhatsApp's note-to-self chat. `operatorId` is never guessed from `allowFrom` or any
  other setting, and unset or invalid means no chat of that connector counts. A connector that cannot tell that a message is
  from a one-to-one chat MUST treat it as shared.
- **FR-049**: The chats behind a session MUST be kept and MUST travel wherever its people do: spawn, delegation, message,
  comment, reply, copy and attachment. A session with any chat behind it that is not the operator's own reads no private
  store, by any route, and files nothing under `personal`. A session that came from a chat app with no chats recorded counts
  as shared, and the first write into it does not change that. A session an app starts counts as shared from the start,
  since the gateway cannot prove who called the app. Which chat is the operator's is judged against the config on
  each request.
- **FR-050**: Closing reads MUST NOT move writes. Such a session writes where it would have, is told nothing of what that
  store holds, and is not told the store's name when it is private.
- **FR-051**: The operator's own one-to-one Telegram chat MUST reach the operator's own personal agents by `@<employee>`
  and reply (FR-036). Another owner's and a member's agents, a connector's `employee`, and every other chat are refused. A
  session with a chat behind it that is not the operator's own reaches no personal agent by message, spawn, delegation or
  comment.
- **FR-052**: No chat token MUST reach a column an older release copies into the people behind a session.
- **FR-053**: A session with a chat behind it that is not the operator's own MUST NOT read, list or search a chat that
  carries a private board whose memory store is in use, nor message it or open its stored files; each is answered as to a
  session that is no member. It reads itself, and a session it spawned that had a shared chat behind it from its first
  turn: a fact of when it was made, whatever `operatorId` says since. A one-to-one chat behind it earns no such exception.
  Boards with no store in use, and private boards' Todos, are read as before. Replies between a parent and its child
  arrive as before.

**Known limits.** A chat that only quotes an entry, and carries no mark of its board, can still be read. A chat that had
read something private and then gets a message from a shared chat still has it in its conversation. What the gateway starts
by itself has no chat behind it: the session of a Todo or cron job an agent set up in a shared chat, and of a board hook
or a board walk, which can run at once.

**Memory page**

- **FR-037**: The page MUST have a store switcher, search over every store the viewer may read,
  and filters for kind, writer, date, strength, project, and source Todo or session.
- **FR-038**: An entry MUST open in a drawer with its text, history and provenance, and the
  actions edit, move, archive, restore and pin, as the viewer's role allows. Strength is shown in words
  (Strong, Fading, Nearly archived), never as a number. People MAY add an entry to a store they may write to. Moving an entry
  out of a private store MUST ask for confirmation that names who will be able to read it.
- **FR-039**: The page MUST have the tabs Pinned, Review, Archive and Activity beside the entry
  list. Review MUST support bulk accept, change and reject. A suggestion with no target cannot be accepted:
  a store is chosen for it, or it is kept where it is, and a bulk accept skips it and says so.
- **FR-040**: The operator MUST see every store but other users' private ones. A personal store
  MUST be visible only to its owner. Other users MUST see the stores of the boards they belong
  to and not the company store. For the company store and open boards, "the operator" here and in FR-047
  is any active owner account, and a paired browser with no account: company powers go by the owner role
  (spec 013, FR-080). A private or personal store never opens by that role.
- **FR-041**: A board viewer reads its store; a collaborator also edits, archives, restores and
  pins; a move needs that right in both stores.
- **FR-047**: An archived entry MUST be deletable for good, after a confirmation, by the operator for
  the company store and open boards, by a board's owner for a private board, and by the owner for a
  personal store. Its text goes from the entry, its history and its suggestions, and from the
  backend's live copy; Activity keeps a line saying who deleted it and when. Sessions never delete.
- **FR-042**: The page MUST follow the Hero design (spec 014) on desktop and phone, light and
  dark, with no AA contrast failure.

**Migration**

- **FR-043**: The operator MUST be able to move many entries between stores by id or filter,
  with a dry run. A moved entry MUST keep the store it was first written to, and its history
  every store since. Archived entries MUST be
  included, and restoring one MUST use its new store.
- **FR-044**: Suggested moves MUST come from a file or the API, and from the gateway's own
  checks for personal-looking entries in shared stores and duplicate deposits.
- **FR-045**: A check of an entry in a private store MUST NOT send its text to any model or
  service other than the memory backend.

**Switch**

- **FR-046**: Memory MUST be off by default. While off, nothing about the gateway changes: no
  tool, no instructions section, no nav item, no new refusal. Connector routing (FR-036) has its
  own setting, also off by default.

### Key Entities

- **Store**: company or a board's. Whether it is private follows its board.
- **Entry**: id, store, text, kind, writer, source session and Todo, dates, strength inputs,
  pinned, archived, the store it came from.
- **Activity record**: a write, deposit, change or refusal: who, when, which store and entry,
  which rule. Never a refused text.
- **Suggestion**: a proposed move, a flag or a duplicate pair, its source, and its outcome.

## Success Criteria *(mandatory)*

- **SC-001**: In a test that writes a unique fact from each of three departments, no session
  recalls another department's fact by any route, on a Claude and on an opencode session.
- **SC-002**: Every engine's first prompt contains a Memory section equal to the session's
  resolved scope.
- **SC-003**: With a private store present, the bytes of a non-member's Memory section, scope
  answer, deposit results, refusals and word-search recall are the same as with that store absent.
  (Semantic recall reads one shared approximate index, so another store's size can change which of
  the session's *own* permitted entries come back. It shows nothing of the other store.)
- **SC-004**: The result of a deposit into a store holding the same fact differs from one into
  an empty store only in the id, and the store's other rows are byte-identical before and after.
- **SC-005**: A session that read a personal store is refused each of: a new entry, an edit and an
  archive in the company store and in a department's. All of them appear in Activity. Its notes,
  messages and delegations answer as they do with memory off.
- **SC-006**: With the backend stopped, every write succeeds, and after it returns every one of
  them is found by semantic recall within two minutes.
- **SC-007**: Recall over 50,000 entries adds at most 50 ms to the backend's own time.
- **SC-008**: With memory off, the tool manifest, instructions and navigation are byte-identical
  to before the feature.
- **SC-010**: After an entry is deleted for good, no memory table holds its text and a semantic search
  of its namespace does not return it. (Chats that wrote or recalled it keep their transcripts.)
- **SC-009**: Every page screen passes AA contrast and has no clipped or overlapping content at
  1440×900 and 390×844, light and dark.

## Assumptions

- Spec 013's private boards, requesters, marks and notice, and spec 018's projects, are on `main`.
  Until phase 3 a session or store that touches a private board gets no memory (plan M14).
- Gateway sign-in is on wherever memory is on.
- Guardrails hold against agents that follow the tools and the API, and against careless scripts.
  They do not hold against a session that sets out to get round them. Every session's shell, on
  a remote host too, holds the gateway's bearer token, which elsewhere in the API counts as the
  operator; and on the gateway's host a shell can read the gateway's files. This is the existing
  trust boundary (spec 005, "Scope of the boundary") and the documentation says so (FR-023).
- The backend server is the operator's to run.

## Out of scope

- A built-in store with no external backend.
- Memory through the remote MCP connector.
- Extracting facts from conversations automatically. Agents write what they choose to.
- Stores for projects inside a department.
- Memory for held sessions, board members' own agents included.
