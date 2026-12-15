# Implementation Plan: Memory Stores and the Memory Page

**Branch**: `spec/memory-stores` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.
Line references verified at `b5320883d` (main). Rows marked **[013]** are on
`feat/todo-calendar-b3` at `e3948f7f0` and are not on main yet; re-verify them when they land.

## 1. What exists

### Scope and identity

| `path:line` | What it is | Use |
|---|---|---|
| `G/sessions/session-scope.ts:14` | `sessionScopeDepartment`: the department a scoped session is held to | rule 2 |
| `G/work-items/store.ts:989` | `linkSession`: writes the session's Todo, role and a `session_linked` event with `via: dispatch \| delegation` | rule 3's source |
| `G/gateway/todo-dispatch.ts:294` | dispatch links the session before its first turn | rule 3 is settled before the first prompt |
| `G/gateway/api.ts:4067` | delegation does the same, with the link role | same |
| `G/gateway/todo-self-start.ts:49` | a session links itself to a Todo it starts, with no `via` | not rule 3 |
| `G/work-items/board-of.ts:7` | `boardOfTodo`: the root's department, null for the company board | the Todo's board |
| `G/work-items/department-scope.ts:75` | `employeeDepartment` | rule 4 |
| `G/gateway/session-comm-guards.ts:551` | `resolveCallerIdentity`: session, operator, unidentified tool, unauthenticated | who is asking |
| `G/gateway/server.ts:536` | the gateway's bearer token is exported to every session's environment | **the hole**: with no session header it resolves to `operator` (`session-comm-guards.ts:574`). FR-019 |
| `G/gateway/auth.ts:500` | `verifiedAuthDeviceId`: a signed-in browser or app, by cookie | tells a person from the bare token |
| `G/mcp/identity.ts:161` | `ensureSessionCapability`: the per-session proof. Given to the MCP server; pi, grok and antigravity put it in the engine's environment already (`G/engines/pi-mcp.ts:47`, `grok-mcp.ts:86`, `antigravity-mcp.ts:76`) | given to every session's own shell (§3) |
| `G/gateway/api.ts:1537`, `G/cli/pair.ts:85` | the pairing challenge: a command on the gateway's host proves it controls the home, then signs in | how `memory adopt` signs in: a bare token is refused, for it too |
| `G/cron/runner.ts:210` | cron links its pre-made Todo before the first turn, with no `via` | not rule 3 (§3.1) |
| `G/gateway/delegation-handoff.ts:206` | a delegation can land in a session that is already running | after the pin: not rule 3 (§3.1) |
| `G/engines/claude-interactive.ts:3274`, `codex.ts:474`, `opencode-server.ts:1103`, `musecode.ts:310`, and the other engines | each sets `HUNDREDFOLD_SESSION_ID` on its child | where the capability joins it |

### Instructions and telling a running session

| `path:line` | What it is | Use |
|---|---|---|
| `G/sessions/context.ts:196` | `buildContext`: the one prompt builder for every engine | the Memory section joins it |
| `G/sessions/context/department-scope.ts:75` | `departmentScopeSections`: a required section built from the session | **pattern followed** |
| `G/engines/opencode-protocol.ts:27` | opencode, musecode, pi, grok and antigravity take the system prompt on a fresh conversation only | a later change needs another way in |
| `G/engines/platform-context.ts:11` | `platformContextRefresh`, read by claude, codex and hermes only | **rejected** as the notice channel: five engines never see it |
| `G/sessions/turn/engine-run.ts:43` | `promptForEngine`: wraps the message with the pause notice and board reminder, for every engine | **the notice channel** (FR-022), with the two rows below |
| `G/sessions/turn/rate-limit-turn.ts:331`, `:347` | the usage-limit retry and the fallback hop build their own prompts, around `promptForEngine` | carry the notice too, as they do the pause notice |
| `G/gateway/api.ts:4790`, `G/voice/deliver.ts:117` | a message steered into a running turn | carries nothing: the notice stays owed to the next turn |
| `G/sessions/pause-notice.ts:278` | `withPauseNotice`, and `withoutPauseNotice` for transcript sync (`G/gateway/external-turns.ts:127`) | **pattern followed**, both halves |

### Tools, routes and gates

| `path:line` | What it is | Use |
|---|---|---|
| `G/mcp/__tests__/tool-manifest-budget.test.ts:11` | `MAX_MANIFEST_TOKENS = 4760`; the pi projection measures exactly 4760 | no room: the tool is gated |
| `G/mcp/server.ts:113`, `:133` | `buildTools`, and `notesEnabledFromConfig` | **pattern followed**: `memoryEnabled`, default false |
| `G/gateway/department-scope/rules.ts:59` | `SCOPED_ROUTES`: every route classified by kind | gains kind `memory` |
| `G/gateway/api.ts:1425` | `handleScopedCaller`, before any route | memory routes pass it and resolve scope themselves |
| `G/accounts/member-router.ts:104`, `member-routes.ts:72` | board members' own routes | memory reads and edits for users |
| `G/accounts/board-members.ts:35` | `getGrant`: viewer, collaborator, owner | FR-041 |
| `G/gateway/remote-mcp/rules.ts:26` | allow-list of the remote connector | memory not added: refused as today |
| `G/gateway/config-payload.ts:12` | keys containing `apikey` are replaced in the config API | hides the credential with no new code |
| `G/gateway/api.ts:1453` | `GET /api/features` | gains `memoryEnabled` |

### Notes and state files

| `path:line` | What it is | Use |
|---|---|---|
| `G/gateway/department-scope/knowledge-routes.ts:38` | `inDepartmentKnowledge`: a scoped session writes only in its department's folder | the rule FR-034 extends |
| `G/gateway/api.ts:1908`, `:1927` | note create and update for everyone else: no scoping | gain the check |

### Storage

| `path:line` | What it is | Use |
|---|---|---|
| `G/work-items/migrate.ts:539` | `V2_ADDITIVE_TABLES`: created when missing, shape-verified at boot | the new tables |
| `G/work-items/search-index.ts:21` | FTS5 with external content | **pattern followed** for word search |

### Private boards [013]

| `path:line` | What it is | Use |
|---|---|---|
| `G/calendar/privacy/requesters.ts:63` | `requesterOf`: the person a session acts for | who a deposit is for |
| `G/calendar/privacy/readable.ts:128` | `Visibility.canReadBoard`: the one membership answer | who may read a private store |
| `G/calendar/privacy/marks.ts:62` | `boardsOfSession`: the private boards a session carries | rule 1 |
| `G/calendar/privacy/marks.ts` | `recordMarks` | a private recall marks the session |
| `G/calendar/privacy/marks.ts:74`, `:85` | `inheritMarks`, `markDelivery` (called at `G/sessions/registry.ts:3130`) | **the mark already travels**: FR-011 needs tests, not code |
| `G/gateway/private-mark-recorder.ts:114` | a message, spawn or delegation marks its target | same |
| `G/gateway/private-boards.ts:90` | `ownerPersonalBoard(host, owner)`: the person's personal board, made on first need | a deposit calls it for the person it is for |
| `G/calendar/privacy/mark-readers.ts:10` | `MarkedSession.mayWrite(board)`, `mayHandTo(employee)` | where a marked session may write |
| `G/gateway/private-mark-gate.ts:43` | `refusal`: 403 `private_mark`, logged, noted in the session | also records to Activity |
| `G/gateway/private-mark-rules.ts:144` | `WRITES_BY_KIND`, a total record over route kinds | adding kind `memory` fails the typecheck until it has a rule, so neither branch can forget the other |
| `G/calendar/privacy/notice.ts:15` | `privateNotice` | label on private recall |
| `G/calendar/privacy/boards.ts:68` | `personalBoardFor(person)` | the personal store's board |

### Connectors and web

| `path:line` | What it is | Use |
|---|---|---|
| `G/gateway/server.ts:793` | a connector instance may be bound to one employee for all its messages | per-message routing joins here |
| `G/sessions/manager.ts:136` | `route(msg, connector, {employee})`: one session per `sessionKey` | an addressed message gets its own key |
| `G/sessions/scoped-connector.ts:11` | scoped employees cannot be reached by connector | unchanged: the user is told |
| `W/lib/nav.ts:56`, `W/lib/app-routes.ts:17`, `W/components/shell/tabs/app-tabs.ts:79`, `W/components/shell/page-routes.tsx:39` | the four places an app page is registered | Memory is an app page like Cron |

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
| M4 | Rule 3's Todo is pinned at the session's first turn; its board is read live | later links cannot move a session's memory, and a Todo that changes board takes its sessions along |
| M5 | Memory's change-of-scope notice and spec 013's "you are marked" are one notice, in `promptForEngine` | every engine's prompt passes through it, and the two prompts built around it (retry and hop, §1) add the same notice |
| M6 | One gated tool, `memory` | Footprint Ladder, §5 |
| M7 | A bare bearer token is refused on memory routes; each session's shell is given that session's own capability | every shell holds the bearer, so trusting it would make the operator's view the default for a careless script. The capability adds no authority: it proves the identity the session has already. It is a guardrail, not a wall (§6). The one command that needs the operator, `memory adopt`, signs in by the pairing challenge and signs out after |
| M8 | Memory needs gateway sign-in on; a config problem otherwise | without it a person cannot be told from a session |
| M9 | One refusal text for "not allowed" and "does not exist" | FR-007, FR-021 |
| M10 | Any unmarked write into a private store is a deposit | one path, so its answer cannot depend on what the caller may read (FR-014) |
| M11 | Strength is computed, not stored: `base × 2^(−days ÷ halfLife)` with `halfLife = H × min(1 + recalls, 8)`, `H` 60 days for facts and 14 for logs; archived under 0.05 | needs no nightly rewrite. A fact never recalled is archived after about 260 days, a log after about 60; one recalled seven times halves in 480. Constants, not settings (Principle V) |
| M12 | Only people pin, until pinned entries are injected (phase 5) | a pin puts text into every session's instructions |
| M13 | Integration branch `feat/memory-stores`, one release PR to `main` per phase | each unit is its own PR and review; `main` only gets whole phases, with memory off by default |
| M14 | Phases 1 and 2 ship without private stores. If spec 013 reaches `main` before phase 3, then until phase 3: a marked session may not use memory; a session whose rule 2, 3 or 4 gives a private board has no write store, so its writes are refused and it recalls company only (it does not fall through, which would file a private department's memories under company); and the page lists no private board, for anyone | fails closed in either merge order |
| M15 | A mark restricts and never grants. Reading always asks `Visibility.canReadBoard` | 013 lets a marked session reply to a requester who is not a member, which marks them. If the mark were a right to read, that reply would open the store |
| M16 | A session whose own store is private and who is not marked yet gets deposits and no default recall of it (FR-005a) | marking it at start instead would stop every employee of a private department from messaging anyone outside it, just because memory was turned on |
| M17 | Scores are not returned, and word search ranks by how many query terms an entry has, then newest | FTS5's own score uses counts over the whole table, private rows included (SC-003) |

### 3.1 Which Todo counts for rule 3

| The session got its Todo by | Counts | Otherwise |
|---|---|---|
| dispatch (`via: dispatch`, role `execute`) | yes | |
| delegation that started the session (`via: delegation`, role `execute`) | yes | |
| delegation landing in a session that already had a turn | no | keeps its answer. The Todo asks for this ("later links do not count"); a fresh session is how to get the other |
| delegation or link with role `review` or `consult`, a comment that wakes someone included | no | rule 4 |
| starting a Todo itself | no | rule 4 |
| cron's own pre-made Todo (no `via`) | no | rule 4, or 5 for a job with no employee. These Todos carry no department, so rule 3 would file an employee's work under company |
| a session older than the feature | its earliest `execute` link with a `via`, if before its first turn | as above |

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
- **VIII.** `private-boards.md` [013] says separate memory stores are not part of it; phase 3
  corrects that line.

## 5. Footprint

Measured with the pinned tokenizer, adding the schema in [contracts/mcp-memory.md](contracts/mcp-memory.md)
to main's 53 tools:

| projection | today | with `memory` | cost | ceiling |
|---|---|---|---|---|
| pi | 4760 | 4894 | +134 | 4760 |
| rpc | 4356 | 4485 | +129 | 4760 |
| openai | 4502 | 4633 | +131 | 4760 |

The ceiling has no room, so the tool is built only when `memory.enabled` is true. The existing
test is unchanged, and a second case pins the belt with memory on at 4894. Lower rungs fail:

- *Extend `search_knowledge` and `create_note`* (rung 1): notes are files with revisions, and one
  schema for both costs the same tokens for everyone, ungated.
- *CLI only* (rung 2): provided (FR-032), but sessions without a shell, and some engines, have no
  other way in.

The Memory section is at most 220 tokens unmarked and 260 marked, asserted by a test over the
longest case.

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
| An unmarked session gets private content by reply | the mark travels [013] |
| The backend is open to the network | refused at start and on every reconnect (FR-018) |
| Prompt injection through stored text | recall returns entries as quoted data with their writer; only people pin (M12) |

**What this cannot enforce**, and the docs say so plainly:

- *A session that sets out to get round it.* The bearer token in every session's shell, remote
  hosts included, is the operator everywhere else in the API. Over HTTP alone it can start a
  session that acts for the operator and read that session, or invite an account that can sign
  in. On the gateway's host a shell can also read `config.yaml`, the database and the capability
  key. This is the standing boundary of spec 005; narrowing what the token may do is work of its
  own.
- *mem0's copies.* mem0 writes the old text of an edited or deleted entry to its own history
  table, and logs the text on update (research R1). Archiving, moving or deleting here does not
  clear them.
- *Backups* contain the database, so they contain personal entries.
- *Company memory through an agent.* A member does not see the company store on the page, but an
  agent they talk to recalls it.

## 7. Web

An app page `memory` at `/memory`, beside Cron and Limits, listed when `memoryEnabled`; on the
phone it is under More. The store switcher and filters sit in the page, not in a section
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
| 3 | Private and personal stores, deposit, mark, notice, connector routing | phase 1, and spec 013 on main |
| 4 | Bulk moves and Review | phases 2 and 3 |
| 5 | Pinned entries in instructions | phases 2 and 3 |

Phase 5 does not depend on 4. Adoption is in phase 1, because an instance with an existing
bank cannot turn memory on without it.

## 10. Risks

| # | Risk | Plan |
|---|---|---|
| R-a | Spec 013's privacy code changes before it lands | phase 3 starts only once it is on main; tasks re-verify the [013] rows first |
| R-b | An index filtered by store returns too few hits for a small store in a large bank (pgvector applies the filter after the HNSW scan) | ask for three times the limit, and add word-search hits when the index returns fewer than asked. Research R3 |
| R-c | The gateway crashes between adding to the backend and recording its id | the add carries the entry id in metadata; an unknown hit carrying it is deleted and ignored |
| R-d | Scope is computed for every turn and recall | indexed reads only; T005 and T019 measure SC-007 |

## 11. Open questions

- **Q1.** Should a person be able to delete an entry for good? Archive keeps the text, and so does
  history. *Recommendation*: yes, in phase 2, from Archive only, by the operator for shared stores
  and the owner for their personal one, clearing the text from its history and leaving an
  Activity line without it. It is the best answer to a secret saved by mistake, but not a full
  one: mem0 keeps its own history of deleted text (§6), so the docs say to clear that too and to
  change the secret. Built only if the operator agrees.
- **Q2.** Members do not see the company store (FR-040), but a session they start with a
  department's employee recalls it by default. So a member can read company memory by asking an
  agent, and hiding it on the page is tidiness, not protection. That matches company notes
  today. *Recommendation*: keep, and say so in the docs. The alternative is to leave company out
  of recall for sessions acting for a member, which makes those agents less useful.
