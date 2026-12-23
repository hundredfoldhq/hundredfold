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

- Re-verify the plan's `path:line` rows the stream touches. **[013]** rows first of all.
- While iterating run only the tests of the files touched (`vitest run <files> --maxWorkers=4`).
  Once, before review: typecheck, lint, the full suite (capped, `nice -n 10`), build, and
  `node scripts/check-footguns.mjs --diff origin/feat/memory-stores`.
- Tests follow Principle VI, with an injected clock and the in-memory backend. No snapshots.
- A new table needs: its DDL constant, `REQUIRED_TABLE_SQL`, `V2_ADDITIVE_TABLES`, a frozen-shape test.
- A new `/api/memory` route needs: its entry in `SCOPED_ROUTES` (kind `memory`), and QA diffs it
  against contracts/memory-api.md, field by field.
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
| 3 | K1 | Private stores: scope, reading, marks, deposits, refusals | senior | principal | phase 1, 013 on main |
| 3 | K2 | What sessions are told about private stores; docs | senior | principal | K1 |
| 3 | L | Private stores in the page, employee grants | senior | principal | J, K1 |
| 3 | M | Connector messages to a named employee | senior | senior | phase 1 on main |
| 4 | N | Bulk moves, suggestions, checks | senior | principal | I, K1 |
| 4 | O | Review tab | senior | senior | H, N, L |
| 5 | P | Pinned entries in instructions | senior | principal | D, I, K2 |

```text
A ──► B ──► D ──────┐
A ──► C ──► E (+ B) ┼──► G ──► phase 1 to main
A ──► F ────────────┤
B2 ─────────────────┘
H ──► J ◄── I ◄── B             phase 2 to main
013 and phase 1 on main ──► K1 ──► K2, L, N ──► O
D, I, K2 ──► P
```

A, B2 and H start at once. B, C and F run together, then D and E, with I beside them. M waits for
phase 1 to reach `main`, so that phase's PR does not carry it.

## Phase 1

### Stream A: Foundations

- [ ] T001 Config `memory` (data-model.md) in `G/shared/config-types.ts` with problems in `G/shared/config.ts` (no sign-in, no url, no key); the key's variable withheld from children (`G/shared/child-env.ts`); `memoryEnabled` on `GET /api/features`. Tests: each problem; the key absent from `GET /api/config` and from a child's environment; a `***` round trip keeps it
- [ ] T002 Tables `memory_stores`, `memory_entries` with FTS5, `memory_index_jobs`, `memory_activity`, `session_memory_scope` in `G/memory/schema.ts`, registered. Test that the bundled SQLite has `pow`
- [ ] T003 `G/memory/backend/types.ts` (contracts/backend.md) and the in-memory test backend, which can be slow, down, or answer with another namespace's refs
- [ ] T004 `G/memory/strength.ts`: the formula and its SQL form, the daily sweep (`faded`). Tests: both forms agree over a grid; pinned never swept; a clock that jumps back
- [ ] T005 `G/memory/service.ts`: write, recall (3× over-fetch, drop what the row does not place in the asked stores, FTS5 fill, order, strengthen what is returned), edit, archive, restore, move, each with its activity and jobs in one transaction. Tests: the lying backend never crosses stores (SC-001); version conflicts; edits collapse in the outbox; word-search order is the same with and without other stores' rows (plan M17); recall over 50,000 rows within SC-007, measured and reported, not asserted in the suite

### Stream B: Scope, identity and API

- [ ] T006 `G/memory/scope.ts`: rules 2 to 5, the pinned Todo (`session_memory_scope`) set at the first turn and backfilled from `session_linked`, its board read live. Tests per rule and for each link route: dispatch, delegation to a new and to an existing session, self-start, review role, cron with and without an employee, a Todo moved or deleted. The expected answers are plan §3.1's table, one test a row
- [ ] T008 `G/memory/access.ts`: session, person, or refused; the bare bearer token is refused with `identify_session`. **Red test first**: bearer-only recall today would be `operator`. Roles for people; one text for a store that is not allowed or not there
- [ ] T009 `G/memory/routes.ts`: `scope`, `recall`, `entries` create, read, edit, archive, restore, `status`, as in contracts/memory-api.md; kind `memory` in `SCOPED_ROUTES`; refusals recorded without text. A `404` for an entry that exists is recorded too (FR-016). If 013 is on the branch, plan M14 in full: marked sessions refused, and a session whose rule gives a private board has no write store and never falls through to company

### Stream B2: Shell identity

- [ ] T007 Give each session's shell its own `HUNDREDFOLD_SESSION_CAPABILITY`, wherever an engine sets `HUNDREDFOLD_SESSION_ID`, local and remote (pi, grok and antigravity have it in the engine's environment already). A shared helper, so the two cannot part. Never in an engine's config file or argv. Test per engine, and that one session's environment never holds another's

### Stream C: mem0

- [ ] T010 `G/memory/backend/mem0.ts` (contracts/backend.md), tested against a local HTTP double that checks every request body, and once against a real mem0 server (evidence on the PR). `open` sends nothing. No text or key in any log line
- [ ] T011 `G/memory/indexer.ts`: the outbox with at most 4 at a time, backoff, start-up resume, orphan clean-up, move as put then delete. Tests, one per rule under "Order" in data-model.md: archive then restore with the delete backing off; an edit, an archive, a move and a namespace change each while a `put` is in flight; a search that meets the new copy before it is recorded; a crash at each step (plan R-c); down for an hour, then SC-006

### Stream D: Instructions

- [ ] T012 `G/memory/instructions.ts` and its place in `buildContext` (contracts/instructions.md), from T006's resolver. Tests: each rule; scoped; no tools attached; the 220-token limit; memory off leaves the prompt byte-identical
- [ ] T013 The change notice in `promptForEngine` with its transcript-sync half, `told` updated on settle. Tests: a Todo moved between turns; a slash command keeps it owed; a failed turn keeps it owed; a fresh conversation gets none; sync does not store it; the usage-limit retry and the fallback hop carry it once (`G/sessions/turn/rate-limit-turn.ts:331`, `:347`), a hop resuming a substitute's conversation included; a steered message leaves it owed
- [ ] T014 One test per engine that its real first prompt holds the section, and a resumed one the notice (SC-002)

### Stream E: Tool and adoption

- [ ] T015 `G/mcp/memory-tools.ts` (contracts/mcp-memory.md); `memoryEnabled` in `buildTools`, default false; kept in the scoped profile; a second budget case pinned to the measured total
- [ ] T016 `POST /adopt` and `hundredfold memory adopt`: signing in by the pairing challenge and out again, batches, dry run with the fading count, repeatable, ids and strengths kept, archived rows, a store already in use moved to the bank's namespace. Tests: each; a run cut in half and repeated; a bad line reported by number; the bare token refused

### Stream F: Note writes

- [ ] T017 [US1] Note create and update from an identified open session: refused in another department's folder and on another employee's file (FR-034), with the scoped gate's checks (case folding, hard links). Only while memory is on (FR-046). Company notes, the coordinator and people are unchanged. Tests: department, employee, no employee, scoped unchanged, memory off unchanged

### Stream G: Close of phase 1

- [ ] T018 `docs/memory.md`: routing, the tool and HTTP, setting up mem0 with a key, adoption, what is enforced and what is not (all of plan §6, the bearer token and mem0's own copies included), backups; `T/` instructions point at it
- [ ] T019 Quickstart 1 to 7 on an ephemeral instance, with SC-007 measured, evidence on the phase's PR

## Phase 2

- [ ] T020 [H] Hero mock-ups: list with filters, all-stores search, entry details with history, edit, move, Pinned, Archive, Activity with refusals, Review, a private store with the move-out confirmation, empty, loading, backend down; desktop and phone, both themes; `check.mjs` clean
- [ ] T021 [I] `GET /entries`, `/stores`, `/activity`, `PUT pin`, `POST move`; live updates to readers only. If 013 is on the branch, no private board's store is listed or counted for anyone until K1 (plan M14)
- [ ] T022 [I] Board members: their routes in `G/accounts/member-routes.ts`, by role (FR-040, FR-041). Tests per role, and that an unreadable store is never named or counted, `movedFrom` and `target` included
- [ ] T023 [J] Page shell: route, nav item, app page, command, feature flag; store switcher and URL state
- [ ] T024 [J] List, search and filters, paging
- [ ] T025 [J] Details: text, history, provenance, edit with conflict, archive, restore, pin, move
- [ ] T026 [J] Pinned, Archive and Activity tabs
- [ ] T027 [J] Phone layouts and the Hero conformance pass
- [ ] T028 Principal: quickstart 8, phase 2 to main

## Phase 3

- [ ] T029 [K1] Re-verify every [013] row of plan §1 on main and correct the plan
- [ ] T030 [K1] Rule 1 and private stores in `G/memory/scope.ts` through `boardsOfSession`, `MarkedSession` and `Visibility`; several marks; FR-005a and FR-005b. Tests: a non-member marked by a reply recalls nothing of the store, unnamed or named; an employee of a private department with no Todo; a Todo's board turned private while a session works on it. No second membership or mark check anywhere in `G/memory/`
- [ ] T031 [K1] A private recall: named only, marks before it answers, label and notice. By id, a private entry is not found unless the session is marked with its store and a member (FR-033). Tests: a failed mark answers nothing; read, edit, archive and a version conflict by id from an unmarked member and from a marked non-member
- [ ] T032 [K1] Deposits: one path, two-field answer, background-only follow-up, and the personal board made when there is none. Tests: a session acting for a user on one board only; a disabled user; SC-004, and that the code path makes the same calls for an empty and a full store
- [ ] T033 [K1] The mark gate's rule for kind `memory`; every mark-gate refusal also recorded in Activity, with the target hidden from those who may not read it
- [ ] T034 [K2] Private lines of the section; the marked notice, shared with 013 (plan M5). Tests: SC-003 byte for byte; a reply marks and tells its receiver on a claude and an opencode session, and one that is not a member is never told the store's name by section, scope, refusal, write result or notice
- [ ] T035 [K2] `docs/memory.md` and `docs/private-boards.md` brought together
- [ ] T036 [L] Personal and private stores in the page; move-out confirmation naming readers; employee grants reached from the personal store; tests that the operator sees no other user's private store
- [ ] T037 [M] `@<employee>` and reply routing at `G/gateway/server.ts:793` with a session per employee and chat (Telegram first; the parsing is shared, the reply lookup per connector); unknown and scoped employees answered; a connector already bound to an employee is unchanged; behind the connector's `addressEmployees`, default off; `docs/`
- [ ] T038 Principal: quickstart 9 and 10, phase 3 to main

## Phase 4

- [ ] T039 [N] Table `memory_suggestions`; `POST /moves` with dry run, resumable, archived included, `moved_from`
- [ ] T040 [N] Suggestions API; the personal-looking check (research R7, precision on a fixture set) and the duplicate-deposit check (R8), both in the background
- [ ] T041 [O] Review tab: kinds, bulk accept, change and reject, confirmation out of private stores
- [ ] T042 Principal: bulk move of 5,000 entries on the sandbox, phase 4 to main

## Phase 5

- [ ] T043 [P] The Pinned section within its limit; sessions may pin and unpin in their own unmarked store through the tool (re-measure the budget); Activity shows it; private pins only in sessions marked for that store
- [ ] T044 [P] Docs: moving `state.md` lines to pinned entries; the note tools stay
- [ ] T045 Principal: a session on each of two boards shows its own pins only; phase 5 to main
