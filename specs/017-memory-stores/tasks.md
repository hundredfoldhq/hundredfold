# Tasks: Memory Stores and the Memory Page

Input: spec.md, plan.md, research.md, data-model.md, contracts/, quickstart.md.
`G/` = `packages/hundredfold/src/`, `W/` = `packages/web/src/`, `T/` = `packages/hundredfold/template/`.

## How the work ships

- Integration branch `feat/memory-stores`, cut from `spec/memory-stores`. Each stream is one
  branch `feat/memory-stores-<stream>` and one PR against it. One PR per phase carries the
  finished phase to `main`, with `memory.enabled` off by default.
- A stream starts when the streams it depends on have merged into the integration branch.
- Each stream is reviewed by the tier in its row, then checked by the principal for fit.

## Rules for every stream

- Re-verify the plan's `path:line` rows the stream touches.
- Cut the branch from `feat/memory-stores` and open the pull request against it. Never merge `main` into a
  stream's branch: the principal brings `main` into the integration branch.
- Run only the tests that cover the change, `nice -n 10 … --maxWorkers=4`, the final check included: covering
  test files, typecheck and lint of what changed, and `node scripts/check-footguns.mjs --diff
  origin/feat/memory-stores`. No full suites. Source-scan guards (every writer of sessions, routes, tables)
  count as covering tests.
- Tests follow Principle VI, with an injected clock and the in-memory backend. No snapshots.
- A new table needs: its DDL constant, `REQUIRED_TABLE_SQL`, `V2_ADDITIVE_TABLES`, a frozen-shape test.
- A new `/api/memory` route needs: its entry in `SCOPED_ROUTES` (kind `memory`) and in `READ_RULES`, and QA
  diffs it against contracts/memory-api.md, field by field.
- Who may do what is asked only of `access.ts`, `scope.ts`, `request-access.ts` and `provenance.ts`, once the
  request's body is all here, with nothing awaited between the answer and what the request changes. After any
  await that follows, ask again before answering.
- Anything under `T/` changed: regenerate and check the instance migration bundle.
- With memory off, nothing changes (SC-008): each stream keeps a test that says so for its part.
- UI: Hero tokens and shared primitives only, every state shown in text as well as colour,
  screenshots at 1440×900 and 390×844 in both themes beside the mock-up, zero AA failures.
- Public repository: no internal ids, hostnames, or names of people or projects.

## Streams

| Phase | Stream | Content | Producer | QA | Depends on |
|---|---|---|---|---|---|
| 1 | A | Tables, config, lifecycle, service, in-memory backend | senior | senior | none |
| 1 | B | Scope resolver, who may call, API | senior | principal | A |
| 1 | B2 | Each session's shell gets its own identity | senior | principal | none |
| 1 | C | mem0 adapter, outbox, status | senior | senior | A |
| 1 | D | Memory section and change notice | senior | senior | B |
| 1 | E | `memory` tool, adoption command | senior | senior | B, C |
| 1 | F | Note writes kept to the session's own department | senior | principal | A |
| 1 | G | Docs, and the phase 1 acceptance run | principal | principal | all of phase 1 |
| 2 | H | Hero mock-ups of every Memory screen | senior | senior | none |
| 2 | I | Page API: list, stores, activity, pin, move, member access | senior | principal | B |
| 2 | J | Memory page | senior | senior | H, I |
| 3 | K1 | Private stores: scope, reading, marks, deposits, refusals | senior | principal | phase 1 |
| 3 | K2 | What sessions are told about private stores; docs | senior | principal | K1 |
| 3 | L | Private stores in the page | senior | principal | J, K1 |
| 3 | M | Connector messages to a named employee | senior | senior | none (cut from the phase 3 branch) |
| 4 | N | Bulk moves, suggestions, checks | senior | principal | I, K1 |
| 4 | O | Review tab | senior | senior | H, N, L |
| 5 | P | Pinned entries in instructions | senior | principal | D, I, K2 |

```text
A ──► B ──► D ──────┐
A ──► C ──► E (+ B) ┼──► G ──► phase 1 to main
A ──► F ────────────┤
B2 ─────────────────┘
H ──► J ◄── I ◄── B             phase 2 to main
phase 1 ──► K1 ──► K2, L, N ──► O
D, I, K2 ──► P
```

A, B2 and H start at once. B, C and F run together, then D and E, with I beside them. M needs
nothing from memory: it is cut from the phase 3 branch.

## Phase 1

### Stream A: Foundations

- [x] T001 Config `memory` (data-model.md) in `G/shared/config-types.ts` with problems in `G/shared/config.ts` (no sign-in, no url, no key); the key's variable withheld from children (`G/shared/child-env.ts`); `memoryEnabled` on `GET /api/features`. Tests: each problem; the key absent from `GET /api/config` and from a child's environment; a `***` round trip keeps it
- [x] T002 Tables `memory_stores`, `memory_entries` with FTS5, `memory_index_jobs`, `memory_activity`, `session_memory_scope` in `G/memory/schema.ts`, registered; `memory_entries_fts` created with `secure-delete` on. Tests: the bundled SQLite has `pow`; a deleted and an edited row's old words are gone from the index's `_data` blocks, read directly and not through `MATCH`
- [x] T003 `G/memory/backend/types.ts` (contracts/backend.md) and the in-memory test backend, which can be slow, down, or answer with another namespace's refs
- [x] T004 `G/memory/strength.ts`: the formula and its SQL form, the daily sweep (`faded`). Tests: both forms agree over a grid; pinned never swept; a clock that jumps back
- [x] T005 `G/memory/service.ts`: write, recall (3× over-fetch, drop what the row does not place in the asked stores, FTS5 fill, order, strengthen what is returned), edit, archive, restore, move, each with its activity and jobs in one transaction; `store_closed` for a write, move or adoption into an archived department's store, whoever asks. Tests: the lying backend never crosses stores (SC-001); version conflicts; edits collapse in the outbox; word-search order is the same with and without other stores' rows (plan M17); the session's project orders close hits and hides none (M18), an entry's project following its Todo; recall over 50,000 rows within SC-007, measured and reported, not asserted in the suite

### Stream B: Scope, identity and API

- [x] T006 `G/memory/scope.ts`: rules 2 to 5, the pinned Todo (`session_memory_scope`) set at the first turn and backfilled from `session_linked`, its board pinned with it. Tests per rule and for each link route: dispatch, delegation to a new and to an existing session, self-start, review role, cron with and without an employee, a Todo moved or deleted. The expected answers are plan §3.1's table, one test a row
- [x] T008 `G/memory/access.ts`: session, person, or refused; the bare bearer token is refused with `identify_session`. **Red test first**: bearer-only recall today would be `operator`. Roles for people; one text for a store that is not allowed or not there. A private board's store is closed to everyone, the operator and its members included (plan M14)
- [x] T009 `G/memory/routes.ts`: `scope`, `recall`, `entries` create, read, edit, archive, restore, `status`, as in contracts/memory-api.md; kind `memory` in `SCOPED_ROUTES`; refusals recorded without text; a session refused on a pinned entry's edit and archive. A `404` for an entry that exists is recorded too (FR-016). Plan M14 in full: a marked session, one whose rule gives a private board, and a person's own agent have no memory and never fall through to company. Held sessions refused (FR-015a). Tests: a store used while its board was open, then made private: every route by name and by id, for the operator, a member and a session; where its refusals are filed; an entry in an open store whose Todo moved to a private board shows and prints no Todo, session or project in recall, to a session that is a member of that board too, and does not mark it; a scoped session recalling a company entry from another department's project sees no project (`mayNameBoard` alone answers yes for any open board, and the scoped redactor does not know project names)

### Stream B2: Shell identity

- [x] T007 Give each session's shell its own `HUNDREDFOLD_SESSION_CAPABILITY`, wherever an engine sets `HUNDREDFOLD_SESSION_ID`, local and remote (pi, grok and antigravity have it in the engine's environment already). A shared helper, so the two cannot part. A held session (`opts.held`) gets none. The transcript redaction covers it as it does the gateway token. Never in an engine's config file or argv. Test per engine, and that one session's environment never holds another's

### Stream C: mem0

- [x] T010 `G/memory/backend/mem0.ts` (contracts/backend.md), tested against a local HTTP double that checks every request body, and once against a real mem0 server started for the run (evidence on the PR). `open` sends nothing. No text or key in any log line
- [x] T011 `G/memory/indexer.ts`: the outbox with at most 4 at a time, backoff, start-up resume, orphan clean-up, move as put then delete. Tests, one per rule under "Order" in data-model.md: archive then restore with the delete backing off; an edit, an archive, a move and a namespace change each while a `put` is in flight; a search that meets the new copy before it is recorded; a crash at each step (plan R-c); down for an hour, then SC-006

### Stream D: Instructions

- [x] T012 `G/memory/instructions.ts` and its place in `buildContext` (contracts/instructions.md), from T006's resolver. Tests: each rule; scoped; no tools attached; the 220-token limit; memory off leaves the prompt byte-identical
- [x] T013 The change notice in `promptForEngine` with its transcript-sync half, `told` updated on settle. Tests: a Todo moved between turns; a slash command keeps it owed; a failed turn keeps it owed; a fresh conversation gets none; sync does not store it; a session marked mid-run in phase 1 is told memory is not available; the usage-limit retry and the fallback hop carry it once (`G/sessions/turn/rate-limit-turn.ts:353`, `:370`), a hop resuming a substitute's conversation included; a steered message leaves it owed
- [x] T014 One test per engine that its real first prompt holds the section, and a resumed one the notice (SC-002)

### Stream E: Tool and adoption

- [x] T015 `G/mcp/memory-tools.ts` (contracts/mcp-memory.md); `memoryEnabled` in `buildTools`, default false, read with `memoryConfigured` and not `memoryOn` in a process the gateway starts, since the key's variable is withheld there; kept in the scoped profile, absent from a held session's list and the remote connector's; budget cases pinned to the measured totals, alone and with the calendar
- [x] T016 `POST /adopt` and `hundredfold memory adopt`: signing in by the pairing challenge and out again, batches, dry run with the fading count, repeatable, ids and strengths kept, archived rows, a store already in use moved to the bank's namespace. Tests: each; a run cut in half and repeated; a bad line reported by number; an id deleted for good is not brought back; a private board's store refused; the bare token refused. A restart after an adoption indexes nothing again (`indexed_on` set with the namespace). Also `POST /reindex` and `hundredfold memory reindex`, on stream C's `reindexStore`: tests for one store and all, a repeat, a private board's store left out of all and refused by name, a session refused

### Stream F: Note writes

- [x] T017 [US1] Note create and update from an identified open session: refused in another department's folder and on another employee's file (FR-034), with the scoped gate's checks (case folding, hard links). Only while memory is on (FR-046). Company notes, the coordinator and people are unchanged. Tests: department, employee, no employee, scoped unchanged, memory off unchanged

### Stream G: Close of phase 1

- [x] T018 `docs/memory.md`: what to do before starting a copied instance home (memory off, or another server, in its config), routing, the tool and HTTP, setting up mem0 with a key, adoption, what is enforced and what is not (all of plan §6, a custom app or a session with no employee that writes notes for a session, the bearer token and mem0's own copies included), backups; `T/` instructions point at it; correct what now says a session's shell does not hold its capability: `T/docs/org.md`, and spec 022 (`spec.md` §1 and Decision 9, `contracts/developer-api.md`), whose hint stays a hint
- [x] T019 Quickstart 1 to 7 on an ephemeral instance, with SC-007 measured, evidence on the phase's PR

## Phase 2

- [x] T020 [H] Hero mock-ups: list with filters, all-stores search, entry details with history, edit, move, Pinned, Archive, Activity with refusals, Review, a private store with the move-out confirmation, delete for good with its confirmation, the project on an entry and the project filter, empty, loading, backend down; desktop and phone, both themes; `check.mjs` clean
- [x] T021 [I] `GET /entries`, `/stores`, `/activity`, `PUT pin`, `POST move`, the project filter; live updates to readers only. No private board's store is listed or counted for anyone until K1, nor reached by move, pin or `/activity` (plan M14). Tests: the `project`, `todo` and `session` filters and `total` match nothing the viewer would see as null
- [x] T022 [I] Board members: their routes in `G/accounts/member-routes.ts`, by role (FR-040, FR-041). Tests per role, and that an unreadable store is never named or counted, `movedFrom`, `project` and `target` included. Ask `MemberVisibility` (`G/accounts/member-visibility.ts`), not plain `Visibility`, which lets a member read any open board's Todo; test an entry whose Todo moved to an open board the member is not on, filters and `total` included
- [x] T022a [I] `DELETE /entries/:id` (FR-047, plan M19). Tests: live and pinned entries refused; no memory table holds the text after, the full-text index included (SC-010, the `_data` blocks read directly); a `put` or `delete` in flight; a private board's store closed (plan M14); the Activity line stays; a session refused
- [x] T023 [J] Page shell: route, nav item, the board member's link, app page, command, feature flag; store switcher and URL state
- [x] T024 [J] List, search and filters, paging, adding an entry
- [x] T025 [J] Details: text, history, provenance, edit with conflict, archive, restore, pin, move, delete for good
- [x] T026 [J] Pinned, Archive and Activity tabs
- [x] T027 [J] Phone layouts and the Hero conformance pass
- [ ] T028 Principal: quickstart 8, phase 2 to main

## Phase 3

- [x] T029 [K1] Re-verify the private-board rows of plan §1 and correct the plan. Then lift M14's rule and its one-line section
- [x] T030 [K1] Rule 1 and private stores in `G/memory/scope.ts` through `boardsOfSession`, `MarkedSession` and `Visibility`; several marks, the first by `first_at` through a new reader in `G/calendar/privacy/marks.ts`; FR-005a and FR-005b; a person's own agent by its mark alone, with no code of its own. Tests: a non-member marked by a reply recalls nothing of the store, unnamed or named; an employee of a private department with no Todo; a Todo's board turned private while a session works on it. No second membership or mark check anywhere in `G/memory/`
- [x] T031 [K1] A private recall: named only, marks before it answers, label and notice. The gateway's own mark recorder skips memory answers (`recordReceived`), so memory records this mark itself. By id, a private entry is not found unless the session is marked with its store and a member (FR-033). Tests: a failed mark answers nothing; read, edit, archive and a version conflict by id from an unmarked member and from a marked non-member
- [x] T032 [K1] Deposits: one path, two-field answer, background-only follow-up, and the personal board made when there is none. Tests: a session acting for a user on one board only; a disabled user; SC-004, and that the code path makes the same calls for an empty and a full store
- [x] T033 [K1] `private_mark` on every memory write, edit and archive outside the private store, recorded in Activity with the target hidden from those who may not read it. Tests: SC-005, and that a marked session's notes, messages and delegations answer as with memory off; delete for good by a private board's owner and a personal store's
- [x] T034 [K2] Private lines of the section; the marked notice (plan M5). Tests: SC-003 byte for byte; a reply marks and tells its receiver on a claude and an opencode session, except for a person's own agent's own board, and one that is not a member is never told the store's name by section, scope, refusal, write result or notice
- [x] T035 [K2] `docs/memory.md`, `docs/private-boards.md` and `docs/internals/private-boards.md` brought together
- [x] T036 [L] Personal and private stores in the page; move-out confirmation naming readers; a link from the personal store to **Agents on this board**; tests that the operator sees no other user's private store
- [x] T037 [M] `@<employee>` and reply routing at `G/gateway/server.ts:838` with a session per employee and chat (Telegram first; the parsing is shared, the reply lookup per connector); unknown and scoped employees answered; a connector already bound to an employee is unchanged; a person's own agents told they cannot be reached this way, unless plan Q5 is answered yes; behind the connector's `addressEmployees`, default off; `docs/`
- [ ] T038 Principal: quickstart 9 and 10, phase 3 to main

## Phase 4

- [x] T039 [N] Table `memory_suggestions`, cleared by deleting for good; `POST /moves` with dry run, resumable, archived included, `moved_from`
- [x] T040 [N] Suggestions API, refused to a marked session outside its private store; the personal-looking check (research R7, precision on a fixture set) and the duplicate-deposit check (R8), both in the background
- [x] T041 [O] Review tab: kinds, bulk accept, change and reject, confirmation out of private stores
- [ ] T042 Principal: bulk move of 5,000 entries on the sandbox, phase 4 to main

## Phase 5

- [x] T043 [P] The Pinned section within its limit; sessions may pin and unpin in their own unmarked store through the tool (re-measure the budget); Activity shows it; private pins only in sessions marked for that store
- [x] T044 [P] Docs: moving `state.md` lines to pinned entries; the note tools stay
- [ ] T045 Principal: a session on each of two boards shows its own pins only; phase 5 to main

## Chat apps

- [x] T046 [Q] `operatorId` per connector, what each connector says of a message, the chats behind a session, private stores
  closed to all but the operator's own one-to-one chat, their own agents reached from it on Telegram, settings and docs
  (FR-048 to FR-053)
