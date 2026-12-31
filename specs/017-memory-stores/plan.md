# Implementation Plan: Memory Stores and the Memory Page

**Branch**: `spec/memory-stores` | **Date**: 2026-12-15, updated 2026-12-29 | **Spec**: [spec.md](spec.md)

`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.
Line references verified at `9de1dc160` (main, 2026-12-29), specs 013 and 018 included. Re-verify the
rows a stream touches. The private-board rows below were verified again at `646a6d899` (2026-12-30): none had moved.

## 1. What exists

### Scope and identity

| `path:line` | What it is | Use |
|---|---|---|
| `G/sessions/session-scope.ts:14` | `sessionScopeDepartment`: the department a scoped session is held to | rule 2 |
| `G/work-items/store.ts:1100` | `linkSession`: writes the session's Todo, role and a `session_linked` event with `via: dispatch \| delegation` | rule 3's source |
| `G/gateway/todo-dispatch.ts:367`, `:453` | dispatch links the session before its first turn | rule 3 is settled before the first prompt |
| `G/gateway/api.ts:4510` | delegation does the same, with the link role | same |
| `G/gateway/todo-self-start.ts:49` | a session links itself to a Todo it starts, with no `via` | not rule 3 |
| `G/work-items/board-of.ts:7` | `boardOfTodo`: the root's department, null for the company board | the Todo's board |
| `G/work-items/department-scope.ts:75` | `employeeDepartment` | rule 4 |
| `G/gateway/session-comm-guards.ts:565` | `resolveCallerIdentity`: session, operator, unidentified tool, unauthenticated | who is asking |
| `G/gateway/server.ts:569` | the gateway's bearer token is exported to every session's environment | **the hole**: with no session header it resolves to `operator` (`session-comm-guards.ts:588`). FR-019 |
| `G/gateway/auth.ts:528` | `verifiedAuthDeviceId`: a signed-in browser or app, by cookie | tells a person from the bare token |
| `G/mcp/identity.ts:162` | `ensureSessionCapability`: the per-session proof. Given to the MCP server; pi, grok and antigravity put it in the engine's environment already (`G/engines/pi-mcp.ts:49`, `grok-mcp.ts:88`, `antigravity-mcp.ts:78`) | given to every session's own shell (§3) |
| `G/gateway/api.ts:1814`, `G/cli/pair.ts:85` | the pairing challenge: a command on the gateway's host proves it controls the home, then signs in | how `memory adopt` signs in: a bare token is refused, for it too |
| `G/cron/runner.ts:228`, `:246` | cron links its pre-made Todo before the first turn, with no `via` | not rule 3 (§3.1) |
| `G/gateway/delegation-handoff.ts:208` | a delegation can land in a session that is already running | after the pin: not rule 3 (§3.1) |
| `G/engines/claude-interactive.ts:3530`, `codex.ts:472`, `opencode-server.ts:1390`, `opencode-launch.ts:194`, `musecode.ts:310`, and the other engines | each sets `HUNDREDFOLD_SESSION_ID` on its child | where the capability joins it, except for a held session (`opts.held`), which has no shell |

### Instructions and telling a running session

| `path:line` | What it is | Use |
|---|---|---|
| `G/sessions/context.ts:198` | `buildContext`: the one prompt builder for every engine | the Memory section joins it |
| `G/sessions/context/department-scope.ts:75` | `departmentScopeSections`: a required section built from the session | **pattern followed** |
| `G/engines/opencode-protocol.ts:28` | opencode, musecode, pi, grok and antigravity take the system prompt on a fresh conversation only | a later change needs another way in |
| `G/engines/platform-context.ts:14` | `platformContextRefresh`, read by claude, codex and hermes only | **rejected** as the notice channel: five engines never see it |
| `G/sessions/turn/engine-run.ts:55` | `promptForEngine`: wraps the message with the pause notice and board reminder, for every engine | **the notice channel** (FR-022), with the two rows below |
| `G/sessions/turn/rate-limit-turn.ts:353`, `:370` | the usage-limit retry and the fallback hop build their own prompts, around `promptForEngine` | carry the notice too, as they do the pause notice |
| `G/gateway/api.ts:5259`, `G/voice/deliver.ts:126` | a message steered into a running turn | carries nothing: the notice stays owed to the next turn |
| `G/sessions/pause-notice.ts:279` | `withPauseNotice`, and `withoutPauseNotice` for transcript sync (`G/gateway/external-turns.ts:147`) | **pattern followed**, both halves |

### Tools, routes and gates

| `path:line` | What it is | Use |
|---|---|---|
| `G/mcp/__tests__/tool-manifest-budget.test.ts:11` | `MAX_MANIFEST_TOKENS = 4960`; the pi projection measures 4959. The gated `calendar` tool has its own total, `WITH_CALENDAR` (`:406`) | no room: the tool is gated |
| `G/mcp/server.ts:120`, `:151` | `buildTools`, and `calendarEnabledFromConfig` | **pattern followed**: `memoryEnabled`, default false |
| `G/gateway/department-scope/rules.ts:61` | `SCOPED_ROUTES`: every route classified by kind | gains kind `memory` |
| `G/gateway/api.ts:1681` | `handleScopedCaller`, before any route | memory routes pass it and resolve scope themselves |
| `G/accounts/member-router.ts:109`, `member-routes.ts:81` | board members' own routes | memory reads and edits for users |
| `G/accounts/board-members.ts:35` | `getGrant`: viewer, collaborator, owner | FR-041 |
| `G/gateway/remote-mcp/rules.ts:26` | allow-list of the remote connector | memory not added: refused as today |
| `G/gateway/config-payload.ts:26` | keys containing `apikey` are replaced in the config API | hides the credential with no new code |
| `G/gateway/api.ts:1724` | `GET /api/features` | gains `memoryEnabled` |

### Notes and state files

| `path:line` | What it is | Use |
|---|---|---|
| `G/gateway/department-scope/knowledge-routes.ts:38` | `inDepartmentKnowledge`: a scoped session writes only in its department's folder | the rule FR-034 extends |
| `G/gateway/api.ts:2188`, `:2207` | note create and update for everyone else: no scoping | gain the check |

### Storage

| `path:line` | What it is | Use |
|---|---|---|
| `G/work-items/migrate.ts:574` | `V2_ADDITIVE_TABLES`: created when missing, shape-verified at boot | the new tables |
| `G/work-items/search-index.ts:21` | FTS5 with external content | **pattern followed** for word search |

### Private boards and projects

| `path:line` | What it is | Use |
|---|---|---|
| `G/calendar/privacy/requesters.ts:119` | `requesterOf`: the person a session acts for | who a deposit is for |
| `G/calendar/privacy/readable.ts:228` | `Visibility.canReadBoard`: the one membership answer | who may read a private store |
| `G/calendar/privacy/marks.ts:64` | `boardsOfSession`: the private boards a session carries, its linked Todo's included, sorted by name | rule 1. "Marked first" needs `first_at`, through a new reader in this module; a linked Todo's board may have no mark row |
| `G/calendar/privacy/marks.ts:17` | `recordMarks` | a private recall marks the session |
| `G/calendar/privacy/marks.ts:93`, `:109` | `inheritMarks`, `markDelivery` (called at `G/sessions/registry.ts:3270`), less a person's own agent's own board (`boardsHeldBack`) | **the mark already travels**: FR-011 needs tests, not code |
| `G/gateway/private-mark-recorder.ts:121` | a message, spawn or delegation marks its target | same |
| `G/gateway/private-boards.ts:95` | `ownerPersonalBoard(host, owner)`: the person's personal board, made on first need | a deposit calls it for the person it is for |
| `G/calendar/privacy/mark-readers.ts:11` | `MarkedSession.mayWrite(board)`: every reader of that board is on every board the session carries | which of several marks' stores may be written |
| `G/gateway/private-mark-recorder.ts:145` | a memory answer marks nothing: its words are not read as naming a board | a private recall records its own mark |
| `G/calendar/privacy/board-move.ts:39` | `ownsBoard`: who owns a private board, the operator included | delete for good in a private store (FR-047) |
| `b51c3faee` | removed the gate that refused a marked session's writes | memory's own refusal lives in `G/memory/access.ts`; nothing else is refused (FR-015) |
| `G/calendar/privacy/personal-employees.ts` | `sessionStanding`: a person's own agent, whose sessions are marked from the first moment | rule 1 gives it its person's store with no code of its own |
| `G/sessions/held/` | held sessions: a list of tools of their own and no shell | no memory (FR-015a) |
| `G/work-items/project-membership.ts:30`, `:35` | `projectIdOfTodo`, `projectsOfTodos` (batch) | an entry's project, and the session's |
| `G/work-items/project-filter.ts:36`, `project-ref.ts:20` | the project filter and references | the page's filter |
| `G/calendar/privacy/notice.ts:37` | `privateNotice` | label on private recall |
| `G/calendar/privacy/boards.ts:69` | `personalBoardFor(person)` | the personal store's board |

### Connectors and web

| `path:line` | What it is | Use |
|---|---|---|
| `G/gateway/server.ts:838` | a connector instance may be bound to one employee for all its messages | per-message routing joins here |
| `G/sessions/manager.ts:151` | `route(msg, connector, {employee})`: one session per `sessionKey` | an addressed message gets its own key |
| `G/sessions/scoped-connector.ts:13`, `:26` | scoped employees and a person's own agents cannot be reached by connector | unchanged: the user is told |
| `W/lib/nav.ts:41`, `W/lib/app-routes.ts:17`, `W/components/shell/tabs/app-tabs.ts:79`, `W/components/shell/page-routes.tsx:43` | the four places an app page is registered | Memory is an app page like Cron |

There is no memory code in the tree today, and no drawer primitive in `W/components/ui/`.

## 2. Shape

```text
 session (MCP tool, or CLI with its session identity)      person (signed in)
                     \                                     /
                      ▼                                   ▼
              G/memory/access.ts   who is asking, which stores, which rule
                                   │
              G/memory/service.ts  recall, write, deposit, edit, archive, move
                      │            │                    │
        memory_entries (record)  memory_activity   memory_index_jobs ──► indexer
                                                                            │
                                                    G/memory/backend/mem0.ts ▼
                                                    the only holder of the key
```

**The gateway's row is the record; the backend is a semantic index of it (call M1).** An entry's
text, store, writer and lifecycle live in the instance database. The backend is asked one thing:
which entries are close in meaning to this query, within these stores. A hit counts only if it
maps to a live row whose *row* says it is in a store the caller may read. So:

- a wrong or stale backend answer cannot cross a store boundary;
- ids are ours, so a move, a restore or a change of backend never changes one (FR-028), and no
  direct access to mem0's database is needed;
- writes work while the backend is down (an outbox indexes them later), and recall falls back
  to FTS5;
- the page can list, sort, filter and page, which mem0's REST API cannot: its list is capped at
  1,000 rows with no offset (research R1).

The cost is that entry text is stored twice. It is small, and a later built-in backend needs the
first copy anyway.

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| M1 | The gateway's row is the record, the backend an index | above |
| M2 | One backend namespace (mem0 `user_id`) per store | isolation in mem0 as well as in the gateway, and an adopted bank keeps its `user_id` as the company store. A move adds in the new namespace, then deletes from the old |
| M3 | Raw add always (`infer: false`) | mem0's extraction reads and merges neighbouring entries, which a deposit forbids (FR-013), and spends on a model with no ceiling. Agents already write distilled facts |
| M4 | Rule 3's Todo and the board it is on are pinned together as the session's first turn starts, and only a pin made then gives the Todo's store; no later move changes it | later links cannot move a session's memory, and neither can a move: a session may reassign its own Todo, so a board read live would let it choose its store. Privacy alone is still read live, of both boards |
| M5 | Memory's change-of-scope notice says when a session has been marked, in `promptForEngine` | spec 013 tells a session with each private answer, and has no notice for one marked by a reply. Every engine's prompt passes through here, and the two prompts built around it (retry and hop, §1) add the same notice |
| M6 | One gated tool, `memory` | Footprint Ladder, §5 |
| M7 | A bare bearer token is refused on memory routes; each session's shell is given that session's own capability | every shell holds the bearer, so trusting it would make the operator's view the default for a careless script. The capability adds no authority: it proves the identity the session has already. It is a guardrail, not a wall (§6). The one command that needs the operator, `memory adopt`, signs in by the pairing challenge and signs out after |
| M8 | Memory needs gateway sign-in on; a config problem otherwise | without it a person cannot be told from a session |
| M9 | One refusal text for "not allowed" and "does not exist" | FR-007, FR-021 |
| M10 | Any unmarked write into a private store is a deposit | one path, so its answer cannot depend on what the caller may read (FR-014) |
| M11 | Strength is computed, not stored: `base × 2^(−days ÷ halfLife)` with `halfLife = H × min(1 + recalls, 8)`, `H` 60 days for facts and 14 for logs; archived under 0.05 | needs no nightly rewrite. A fact never recalled is archived after about 260 days, a log after about 60; one recalled seven times halves in 480. Constants, not settings (Principle V) |
| M12 | Only people pin until pinned entries are injected (phase 5). From then a session also pins, and unpins what a session pinned, only in the store it writes to and only while not marked | a pin puts text into every session's instructions, so a session reaches no other store's, never a private one, and takes off no person's pin |
| M13 | Integration branch `feat/memory-stores`, one release PR to `main` per phase | each unit is its own PR and review; `main` only gets whole phases, with memory off by default |
| M14 | **Lifted in phase 3.** Phases 1 and 2 ship without private stores, and private boards are in use already. So until K1 a private board's store is closed to **every caller on every route**, as source and as destination: naming it answers `store_not_available`, an entry in it is `not_found` by id, `adopt` refuses it, and it is left out of lists, counts, Activity and live updates, for its members and the operator too. A session that is marked, or whose rule 2, 3 or 4 gives a private board, has no memory at all and does not fall through, which would file a private department's memories under company. One function in `G/memory/access.ts` answers "is this store closed", asked on each request, so a board made private after its store was used closes at once | fails closed |
| M15 | A mark restricts and never grants. Reading always asks `Visibility.canReadBoard` | 013 lets a marked session reply to a requester who is not a member, which marks them. If the mark were a right to read, that reply would open the store |
| M16 | A session whose own store is private and who is not marked yet gets deposits and no default recall of it (FR-005a). That is an employee of a private department, or a scoped session of one, with no Todo: a session on a private board's Todo carries that board through its linked Todo (`marks.ts:58`) from its first turn, so rule 1 applies to it | marking it at start instead would hide every such chat, and every chat it writes to, from everyone off the board, just because memory was turned on. A person's own agent is marked at its start by spec 013, so it recalls its person's store by default |
| M18 | An index hit from the session's own project has its score multiplied by 1.15; in word search the project breaks ties | enough to order close matches, too little to bury a better answer from elsewhere in the department. A constant (Principle V) |
| M19 | Deleting for good is a separate step after archiving, for people only, and removes the text from the entry and its history | a secret saved by mistake needs it, and one click must not lose anything |
| M17 | Scores are not returned, and word search ranks by how many query terms an entry has, then newest | FTS5's own score uses counts over the whole table, private rows included (SC-003) |

### 3.1 Which Todo counts for rule 3

The session is pinned to the Todo and to the board that Todo is on then (`todo_board`). Rule 3 gives that
board's store from then on, whoever moves or deletes the Todo. Until phase 3 (M14) the session has no memory
while the board it started on is private, or the one its Todo is on now is, linked to the Todo or not. From
phase 3 the rules for private stores apply instead (FR-004, FR-005a).

A copy of a session follows the same Todo by the same rules: it holds what its source holds, and has no link
of its own to tell it by.

A session from outside a dedicated department that started on one of its Todos has no memory either, whenever it
was pinned (FR-005c). The hold rule keeps such Todos from other departments' agents, and a session with no
employee is refused there too (409 `department-boundary`), so this covers the sessions started before the
department was made dedicated, and those of an agent that has since left it.

The turn runner makes the pin as the first turn starts, before the session can act, and says so
(`todo_counts`). A session pinned any later or from anywhere else gets no store from its Todo, whether that
Todo moved or not: rule 4 applies, else rule 5. That is a session that had a turn while memory was off or
before the feature (it has answered, or a turn of it reached its engine), and one first asked about in the
middle of a first turn that started with memory off. It may have moved its own Todo by then, and it cannot
change its employee's department. Its Todo and that board are still recorded, so a private board gives it no
memory. A session pinned properly keeps its pin when memory is turned off and on again.

| The session got its Todo by | Counts | Otherwise |
|---|---|---|
| dispatch (`via: dispatch`, role `execute`) | yes | |
| delegation that started the session (`via: delegation`, role `execute`) | yes | |
| delegation landing in a session that already had a turn | no | keeps its answer. The Todo asks for this ("later links do not count"); a fresh session is how to get the other |
| delegation or link with role `review` or `consult`, a comment that wakes someone included | no | rule 4 |
| starting a Todo itself | no | rule 4 |
| cron's own pre-made Todo (no `via`) | no | rule 4, or 5 for a job with no employee. These Todos carry no department, so rule 3 would file an employee's work under company |
| dispatch or delegation after another link, even before its first turn (woken by a mention, then delegated to) | no | rule 4: it started on the first |
| a session older than the feature, or not pinned as its first turn started | no: its first link of any kind, if that is a dispatch or delegation to execute from before its first answer, is recorded for what a private board hides | rule 4, else 5 |

## 4. Constitution check

- **II.** Rung 3: the system closes the routing loop the operator closes by hand. The page is
  rung 4 and is there because a routing decision nobody can audit is a black box. Spend: no model
  calls; embeddings only, one per write, edit, move or recall. The indexer handles at most 4
  requests at a time, and bulk moves are operator-started.
- **III.** Not a fix. The bearer finding (M7) has a red test: a bare-token recall answers 403.
- **IV.** Rung 3, gated. Arithmetic in §5.
- **V.** The backend interface has one implementation. Justified in §8.
- **VI.** Scope resolution, decay, deposit parity, refusals and the outbox are branching logic
  with injected clock and backend. No snapshots.
- **VII.** §1.
- **VIII.** `docs/private-boards.md` and `docs/internals/private-boards.md` describe marks and what an
  engine's own memory keeps; phase 3 adds the memory stores to both.

## 5. Footprint

The cost was measured on 2026-12-15 with the pinned tokenizer, for the schema in
[contracts/mcp-memory.md](contracts/mcp-memory.md), and is added here to today's totals. T015 measures again.

| projection | today | with `calendar` | cost of `memory` | with both | ceiling, all switches off |
|---|---|---|---|---|---|
| pi | 4959 | 5147 | +134 | 5281 | 4960 |
| rpc | 4548 | 4730 | +129 | 4859 | 4960 |
| openai | 4696 | 4881 | +131 | 5012 | 4960 |

The ceiling has no room, so the tool is built only when `memory.enabled` is true. The existing
tests are unchanged, and new cases pin the belt with memory on, alone and with the calendar. Lower rungs fail:

- *Extend `search_knowledge` and `create_note`* (rung 1): notes are files with revisions, and one
  schema for both costs the same tokens for everyone, ungated.
- *CLI only* (rung 2): provided (FR-032), but sessions without a shell, and some engines, have no
  other way in.

The Memory section is at most 220 tokens unmarked and 260 marked, asserted by a test over the
longest case with one private store listed. Every private store a session may name is listed (FR-020), about 20
tokens each. Without the tool the section gives the whole request, and its limits are 340 unmarked and 260 marked.

## 6. Security

| Threat | Answer |
|---|---|
| A session names another store | refused from the resolved scope, before the backend is asked |
| The backend returns another store's entry | dropped: the row's store decides |
| A reply marks a non-member | it can restrict them, never let them read (M15); they are told "a private store" |
| An entry moved out of a private store names it | `movedFrom`, history and suggestions hide a store the viewer may not read (FR-028a) |
| A script uses the bare bearer token | refused (M7) |
| A refusal, count or timing reveals a private store | one refusal text (M9); deposits take one path with no lookup; scope and section list only readable stores |
| Refused text leaks through Activity | never recorded; the target store's name is shown only to its readers |
| An unmarked session gets private content by reply | the mark travels (spec 013), except a person's own agent's own board |
| The backend is open to the network | refused at start, on every reconnect and by a check every 60 s (FR-018). A server reopened without auth between two calls can be sent entry text and the key for up to 60 s |
| Prompt injection through stored text | recall and the Pinned part give entries as quoted data with their writer, one line each, with nothing that ends a line or opens a tag. A session pins only in its own unmarked store (M12), but a session whose own store is the company's can put text into every session's instructions, and Activity is where that is seen |

**What this cannot enforce**, and the docs say so plainly:

- *Asking another department.* An open department's agent can still ask another department's agent, by a
  Todo or a message, and is told whatever that agent chooses to answer. It need
  not ask: it can read the chats of another department's agent, a dedicated department's included, with
  what they recalled in them. Chats on a private board stay closed to it.
- *Working in another open department.* Rule 3 lets an agent work in the store of the open board it is
  given work on, and an agent can give itself such work: one that can make and delegate Todos can start a
  session of its own on another open department's Todo, and that session reads and writes that department's
  store. Scoping holds a department's own agents in; it does not keep an open department's agent, which
  may be assigned a scoped department's Todos, out of that department's store. Only a dedicated department
  (FR-005c) and a private board do.
- *What a marked session writes elsewhere.* It can still put what it read in a note, a comment or a
  message. Spec 013 dropped that check on purpose; its notice asks, and nothing checks.
- *A session that sets out to get round it.* The bearer token in every session's shell, remote
  hosts included, is the operator everywhere else in the API. Over HTTP alone it can start a
  session that acts for the operator and read that session, or invite an account that can sign
  in. On the gateway's host a shell can also read `config.yaml`, the database and the capability
  key. This is the standing boundary of spec 005; narrowing what the token may do is work of its
  own.
- *Note writes through a session with no employee, or an app.* FR-034 holds an employee's session. That
  session can start one with no employee, which may write any note, or call an app that has the
  `notes.create` permission.
- *mem0's copies.* mem0 writes the old text of an edited or deleted entry to its own history
  table, and logs the text on update (research R1). Archiving, moving or deleting here does not
  clear them. A copy left by a crash (data-model.md, "Order") stays there until a search meets it.
- *The database file.* Deleting for good clears the memory tables and the search index. SQLite may keep the
  old text in freed pages until it writes over them, so the file is not promised clean.
- *A bank and a private store.* A bank can't be adopted into a private store. A namespace or ids chosen for an open
  store can still end up in a private one: its board is made private later, or an adopted entry is moved into a
  private store. `adopt` then answers that they are in use, in the same words as for any store. Whoever adopted them
  knew them already.
- *Backups* contain the database, so they contain personal entries.
- *Company memory through an agent.* A member does not see the company store on the page, but an
  agent they talk to recalls it.

## 7. Web

An app page `memory` at `/memory`, beside Cron and Limits, listed when `memoryEnabled`; on the
phone it is under More. A board member reaches it from a link beside their Calendar. The store switcher and filters sit in the page, not in a section
sidebar (Hero contract v4.1: only Chats and Consoles have one; the calendar was a later decision).
Entry details open in a side panel inside the tab at desktop width and as a pushed view with a
back control on the phone, using the Todo detail's pattern rather than a new overlay primitive.
Screens are drawn as Hero mock-ups first (stream H) and built to them.

## 8. Complexity tracking

| Departure | Why | Simpler option rejected because |
|---|---|---|
| `MemoryBackend` interface with one implementation | the operator decided on an adapter with a built-in store later, and the test suite is a second consumer from day one (an in-memory backend that can be slow, down, or wrong) | calling mem0 directly: SC-001 and SC-006 need a backend that lies and one that stops |
| Text held in both the database and the backend | M1 | text only in mem0: no paging, no offline writes, ids change on move |

## 9. Phases and release

| Phase | Ships | Needs |
|---|---|---|
| 1 | Stores, scope, API, tool, mem0 adapter, lifecycle, adoption, Memory section, note scoping, docs | main |
| 2 | Memory page: list, search, details, Archive, Activity, Pinned | phase 1 |
| 3 | Private and personal stores, deposit, mark, notice, connector routing | phase 1 |
| 4 | Bulk moves and Review | phases 2 and 3 |
| 5 | Pinned entries in instructions | phases 2 and 3 |

Phase 5 does not depend on 4. Adoption is in phase 1, because an instance with an existing
bank cannot turn memory on without it.

## 10. Risks

| # | Risk | Plan |
|---|---|---|
| R-a | Spec 013's privacy code keeps changing on `main` | memory asks `Visibility`, `boardsOfSession` and `sessionStanding` and copies none of them; K1 re-verifies the rows first |
| R-b | An index filtered by store returns too few hits for a small store in a large bank (pgvector applies the filter after the HNSW scan) | ask for three times the limit, and add word-search hits when the index returns fewer than asked. Research R3 |
| R-c | The gateway crashes between adding to the backend and recording its id | the add carries the entry id in metadata; an unknown hit carrying it is deleted and ignored |
| R-d | Scope is computed for every turn and recall | indexed reads only; T005 and T019 measure SC-007 |

## 11. Questions put to the operator (2026-12-29)

- **Q1.** Delete an entry for good: yes, from the archive only (FR-047, M19), on the recommendation. It is the best answer to a
  secret saved by mistake, but not a full one: mem0 keeps its own history of deleted text (§6), and
  chats keep their transcripts, so the docs say to clear mem0's and to change the secret.
- **Q2.** Company memory stays recallable by an agent a member talks to, as company notes are, and the docs
  say so.
- **Q3, answered 2026-12-30.** The mark refuses only memory writes outside the private store (FR-015).
  The first request asked for shared notes, other boards and messages to non-members to be refused as
  well; `main` has since dropped those checks for private boards.
- **Q5, answered 2026-12-31** (FR-051: the operator's own agents, from their own one-to-one chat). May a connector message reach a person's own agent? `main` refuses it for every connector,
  so nothing that can read a personal store can be reached from a phone. *Recommendation*: allow it for the
  operator's own agents, in a one-to-one chat, from a sender the connector's settings name as its owner,
  and nowhere else. M ships for the company's agents
  either way; the answer only adds this.
- **Q4.** One store per department, projects included (FR-023a, M18).
