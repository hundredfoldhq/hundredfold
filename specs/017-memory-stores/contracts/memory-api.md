# Contract: Memory HTTP API

Base `/api/memory`. JSON in and out. While memory is off every route answers `404`.

## Who may call

| Caller | How it is known | Rules |
|---|---|---|
| Session | `x-hundredfold-caller-session` and `x-hundredfold-session-capability` | its resolved scope |
| Person | signed-in cookie | the stores they may read, by role |
| Bare bearer token, or an identity that does not verify | | `403 identify_session` |
| Remote MCP connector | | `403`, as every route outside its profile |
| Held session | spec 013 | the held router's `404`, as every route outside its list |

A session with a chat behind it that is not the operator's own (FR-049) is answered by every route as one that is no member
of any private store: `private` is empty and `deposit` null in `GET /scope`; a private store it names, `personal` included,
is `store_not_available` in the words used for one that is not there; an entry of one is `not_found`; and nothing is pinned
from one. Its write store does not change. Where that store is private, its name is "a private store" and its id null,
`because` is "this session's private memory is closed by an app or a chat behind it" (a marked session's stays "this session works with private content"), a write that names no store is a deposit, and a
write that names it is refused. No route or field is added.

`403 identify_session`: "Memory needs to know which session is asking. Send
x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability:
$HUNDREDFOLD_SESSION_CAPABILITY."

Columns below: **S** session, **P** person, **O** operator only, as FR-040 says who that is. `phase` is when the route or
field ships.

## Errors

`{ "error": "<text>", "code": "<code>" }`

| status | code | when |
|---|---|---|
| 400 | `bad_request` | a missing or wrong field, named in `error` |
| 403 | `identify_session` | above |
| 403 | `store_not_available` | the named store is not one this caller may use this way. The same text whether or not it exists: "That store is not available to this session. It writes to <write store> and recalls <stores>." For a person: "That store is not available to you." |
| 403 | `private_mark` | a marked session asked for a memory write outside its private store. The same text whatever it named: "This session carries private content, so it writes to <write store> and nowhere else." |
| 403 | `not_allowed` | the caller may read the entry but not do this to it |
| 404 | `not_found` | no such entry, or one in a store the caller may not read |
| 409 | `version_conflict` | body adds `current` (the entry) |
| 409 | `store_closed` | the department is archived, or the store is the personal store of somebody whose account is disabled or gone: no new entry, move into it or adoption. What it holds can still be edited, archived, restored, moved out and deleted |
| 409 | `not_archived` | deleting for good an entry that is not archived |
| 409 | `confirm_move` | a move out of a private store without `confirm`; adds `readers` and, when there are any, `otherReaders` |
| 409 | `namespace_in_use` | see `POST /adopt` |
| 413 | `too_long` | text over 4,000 characters |

Every `403` memory gives is recorded in Activity, except `identify_session`, which is logged: nobody is known to
have asked. A request another gate answers first (a held session's, or a scoped session's whose binding is lost)
never reaches memory and is not recorded there. A `404` for an entry's id is recorded too; the caller is told the same
whether there is such an entry or not.

A refusal over a store the caller may not read or that is none, or over an entry that is in such a store or in none,
is filed alike, by name or by id, for a session and for a person: its `target` is "another store" and its `entryId` null, and it holds no name or id. A session's is filed under
its write store as every refusal of a session is. A person's is filed under `company`, so only those who read the
company's store see it. A member does not, their own refusals included.

A store the caller may not read is never named in an answer. Where a session's own write store is one
(it was marked by a reply and is not a member), its name is "a private store" and its id is null,
here and in the refusal text. While it is so hidden, a write that names any store is `private_mark`, its own store included, or success would
confirm a guess at the name. With no write store, the refusal reads "This session carries private content, so it
has nowhere to write."

## The entry

```json
{ "id": "mem_1a2b3c4d5e6f", "store": "board:support", "storeName": "Support", "private": false,
  "text": "…", "kind": "fact",
  "writer": { "kind": "employee", "id": "support-agent", "name": "Support Agent" },
  "sessionId": "…", "sessionTitle": "…", "todoId": "SUP-12", "project": { "ref": "support:website", "name": "Website" },
  "deposited": false,
  "createdAt": "…", "updatedAt": "…", "version": 1,
  "strength": 0.82, "recallCount": 3, "lastUsedAt": "…",
  "pinned": false, "archivedAt": null, "archivedReason": null, "movedFrom": null,
  "indexed": true }
```

**One rule for every answer**, recall, history, activity, suggestions and live updates included: `sessionId`,
`sessionTitle`, `todoId`, `project` and `movedFrom` are null when the viewer may not read what they name
(`Visibility.canReadTodo`, and `mayNameBoard` for a project), and for a session also when they are on a private board whose mark it does
not carry, member or not. A filter by one of them never matches an entry
on which the viewer would see null, and `total` does not count it.

## Sessions

### `GET /scope` (S, phase 1)

```json
{ "writeStore": { "id": "board:support", "name": "Support" },
  "rule": "todo", "because": "this session started on SUP-12, on the Support board",
  "recall": [ { "id": "board:support", "name": "Support" }, { "id": "company", "name": "Company" } ],
  "mayName": ["company"],
  "private": [], "deposit": null, "marked": false }
```

`rule`: `mark`, `scope`, `todo`, `employee`, `default`. Phase 3 fills `private` (stores it may name,
`{id, name}`), `deposit` (`{ "store": "personal", "for": "<person's name>" }` when it acts for
someone) and `marked`.

A session that FR-005c leaves without memory gets `writeStore` null, `rule` `unavailable`, `because` "this session
works on a Todo of a dedicated department that is not its own", and empty lists; its other requests are refused
with `not_allowed`.

`private` lists every private store the session is a member of, its write store among them. `mayName` is empty for a
marked session, which may still name in a recall anything it recalls or is a member of. A scoped session is held to its
department's private store, whatever the person it acts for may read; it may still deposit for that person.

`recall` follows FR-008. A marked session's write store is never the personal store of somebody whose account is
disabled or gone. With no marked board's store that may take what it read, `writeStore` is null. For a marked session that is not a member `writeStore` is
`{ "id": null, "name": "a private store" }`, `because` is "this session works with private
content", and `private` does not list it.

### `POST /recall` (S, phase 1)

Request: `{ "query": "…", "store"?: "…", "kind"?: "fact"|"log", "limit"?: 8 }` (`limit` 1 to 25).

```json
{ "entries": [ { "id": "…", "store": "board:support", "text": "…", "kind": "fact",
                 "project": "Website", "writer": "support-agent", "createdAt": "…", "strength": 0.82 } ],
  "stores": ["board:support", "company"], "degraded": false }
```

`degraded` is true when the answer came from a word search alone. A recall of a private store adds
`"private": true` to its entries and `privateNotice` (013's text), and marks the session before the
answer is sent; if the mark cannot be recorded the answer is `500` with no entries.

### `POST /entries` (S, P; phase 1)

Request: `{ "text": "…", "kind"?: "fact", "store"?: "…" }`. A person must name a store.

Answer `201`: `{ "id": "mem_…", "stored": true, "store": "board:support", "storeName": "Support", "rule": "todo" }`
`rule` is as in `GET /scope`, or `named` when the request named the store, as a person's always does.

A **deposit** answers `201` with exactly `{ "id": "mem_…", "stored": true }`. It is every
write into a private store by a session that is not both marked with that store and a member of it:
one naming `personal`, one naming a private store it may read, one whose own store is private
(FR-005a), and one marked without being a member (FR-005b).

## Entries

| Route | Who | Body | Answer |
|---|---|---|---|
| `GET /entries/:id` (1) | S, P | | `{ entry, history: [Activity], can: { edit, move, archive, restore, pin, delete } }`. A session gets only entries its scope covers (below) |
| `PATCH /entries/:id` (1) | S, P | `{ text?, kind?, version }` | `{ entry }` |
| `POST /entries/:id/archive` (1) | S, P | `{ version }` | `{ entry }` |
| `POST /entries/:id/restore` (1) | P | `{ version }` | `{ entry }` |
| `PUT /entries/:id/pin` (2) | S, P | `{ pinned }` | `{ entry }`. A session, only as below (phase 5) |
| `POST /entries/:id/move` (2) | P | `{ store, version, confirm? }` | `{ entry }`. Out of a private store, whatever the target, without `confirm`: `409 confirm_move` (below) |
| `DELETE /entries/:id` (2) | P | `{ version, confirm: true }` | `{ deleted: true }`. Only an archived entry (`409 not_archived`), only those FR-047 names (`403 not_allowed`); without `confirm`, `400` |

**`confirm_move`.** `readers` is the names of the people who will be able to read the target store, as far as the
mover may be told of them (the operator: all of them; a board member: those who share a board with them), and
`otherReaders` is how many more there are, left out when none. A target the mover may not use is
`store_not_available`, answered before any reader is named. A session reading, editing or archiving an entry of a
private store is answered with `privateNotice` too, its `409` included.

`can` is absent for sessions. `history` holds changes only: refusals are in Activity. A line's `id`, here and
in `GET /activity`, is an opaque string, `mac_<12 hex>`: it says nothing of order or of how many lines there are.

`lastUsedAt` is when a session's recall last returned the entry, and null when none has.

**By id, for a session.** It reaches entries of the stores it recalls by default (FR-008), and edits
or archives those of its write store and company, pinned ones excepted (`403 not_allowed`). An entry in a private store is `404` on all of
these routes, `409`'s `current` included, unless the session is marked with that store and is a
member. Naming the store in a recall is what marks it; an id never does.

**Pin, for a session (phase 5).** It pins and unpins only entries of the store it writes to, and only while it is not
marked. It unpins only a pin a session made, its own or another's: a person's pin is `403 not_allowed`, and the refusal
is in Activity. Whose pin it is comes from the entry's last `pin` line, and anything unclear counts as a person's.
Asking to pin what is pinned changes nothing, so it cannot take a person's pin over. Another store's entry is `403
not_allowed`; a marked session's refusal is `403` too. So a session never pins in a
private store: unmarked it cannot reach that store's entries by id, and marked it may not pin. A pin puts the entry into
the instructions of every session that recalls the store (contracts/instructions.md). While an entry is pinned, by
anyone, a session may neither edit nor archive it; after unpinning a session's pin it may, as any other. That refusal
is `403 not_allowed`, and says to unpin the entry first where the session can: a session's pin in the store it pins in.
Anywhere else it says only a person may change it. Activity shows each pin and unpin with who made it.

**Pin, move and delete, for a person.** A pin or an unpin leaves `version` as it is: it changes no words, and a
pinned entry is simply never faded. Whenever a pin comes off an entry that stays live, the entry is at full strength
again (phase 5), so that a long pin is not followed by the sweep that night. A move to another store takes the pin off,
in the same change, whether it is this route, `POST /moves` or accepting a suggestion: a pin is a decision about one
store's sessions. Activity then has an `unpin` line under the store it left, and nothing tells the store it arrives in.
A move to the store it is in changes nothing. Asking for what already is answers the entry and records nothing. Pinning an
archived entry is `403 not_allowed`: restore it first. A move answers the entry as its mover may see it, `movedFrom`
included only when they may read that store.

### `GET /entries` (P, phase 2)

Query: `store` (repeatable; default every readable one), `q`, `kind`, `writer`, `from`, `to`,
`minStrength`, `maxStrength`, `todo`, `session`, `project` (repeatable; a project's id or `<department>:<slug>`,
read as spec 018 reads a project filter), `state` (`live` default, `archived`, `pinned`),
`sort` (`relevance` with `q`, else `newest`, `strength`), `limit` (50, at most 200), `cursor`.

`{ entries: [Entry], nextCursor, total, degraded }`. `store` names only stores the viewer may read
(`403 store_not_available`). `from` and `to` are a date or a time; a day given as `to` is included whole. A cursor
holds the list still while entries are added, archived or moved, and strength is measured at the first page's time;
one this list did not give is `400`.

With `q`, entries holding every word of it (of a longer query, its 8 longest) come first, the index's best among them
first; then what the index finds
near the query, with room kept for entries holding only some of the words. The words are always searched, so an entry
holding them is found however many neighbours the index has. **What is found, and so `total`, includes the index's
nearest entries whether or not they hold a word of the query**: no score cuts them off, since scores differ by
embedder. So on a search `total` is how many were ranked, not how many match, and the page does not present it as a
count of matches. The index is asked about at most 4 stores at a time, and about no more once one has failed. It has 10 s for the whole
search, however many stores that is; after that the words alone answer.

With `q` there is no cursor (`400` with one) and `nextCursor` is null. `total` is how many were found, **at most 200**,
and `entries` holds `limit` of them, so more than `limit` found are reached only by a larger `limit`. By relevance the
room kept for entries holding only some words is a share of the page, so a larger `limit` can also reorder the first ones.
`degraded` is true when the index could not answer and words alone were searched. The index holds no archived entry, so
`state=archived` is searched by words alone, and `degraded` is false.

### `GET /stores` (P, phase 2)

`{ stores: [ { id, name, kind: "company"|"board"|"personal", private, entries, archived, role: "operator"|"viewer"|"collaborator"|"owner", closed } ] }`

Every store the viewer may read: the company's when it is theirs, and every department's **whether or not anything
has been written to it**, with counts of 0. An archived department's store is listed only while it has been used.
Company first, then by name. `entries` counts live entries, pinned ones among them. A personal board's store is named
"Personal", here, in an entry's `storeName` and in the answer to a write, whatever the board's slug is.
`closed` says that a department is archived and nothing else: the personal store of somebody whose account is disabled
or gone is listed to nobody, since its owner cannot sign in and a personal board has no other person on it.

### `GET /activity` (P, phase 2)

Query: `store`, `action` (repeatable), `actor`, `limit`, `cursor`.
`{ activity: [ { id, at, action, entryId, store, target, actor, sessionId, todoId, rule, detail } ], nextCursor }`,
with the visibility rules of data-model.md. Without `store`, every store the viewer may read, used or not. Newest
first; `limit` 50, at most 200. `actor` is a writer's id, or `gateway` for what the gateway did itself.

A move is two lines, one under each store. **The `in` line is left out when both of its stores are asked about**, so
one move is one line to whoever sees both. A refused request's `entryId` is null when that entry is now in a store the
viewer may not read.

A cursor carries the `id` of the last line shown, and the line's place is looked up when it is used. One whose
line the viewer may no longer read still works: the answer goes on from that place, with what they may read now.
One that names no line is `400`, as a bad cursor of `GET /entries` is.

## Board members (phase 2)

A board member's sign-in reaches memory only under `/api/member/memory/`, with the bodies, answers and errors above:

| Route under `/api/member/memory/` | As |
|---|---|
| `GET entries`, `POST entries` | `GET /entries`, `POST /entries` |
| `GET stores`, `GET activity` | `GET /stores`, `GET /activity` |
| `GET entries/:id`, `PATCH entries/:id`, `DELETE entries/:id` | the same under `/entries/:id` |
| `POST entries/:id/archive`, `POST entries/:id/restore`, `PUT entries/:id/pin`, `POST entries/:id/move` | the same |

Since phase 4 they also have `GET review`, `POST review/decide` and `POST suggestions`, as `/review`, `/review/decide` and
`/suggestions`, by their role on each store: a viewer lists and changes nothing. A target a member may not read is refused in
the same words as one there is none of.

There is no `scope`, `recall`, `status` or `moves`. While memory is off all of them are `404`.

`GET /api/features`, which a member's pages already ask, says `memoryEnabled` (2): true exactly while these routes
answer, so false with memory off or unable to run, gateway sign-in off included. The operator's answer has the same
field. The page, its nav item and a member's link are drawn only while it is true.

They read the stores of the boards they have a grant on, never the company's. A viewer only reads: naming a store to
write or move into is `403 store_not_available`, and changing an entry `403 not_allowed`. A collaborator or owner
writes, edits, archives, restores and pins, and moves between two stores they can write. Delete for good is `403
not_allowed` for every member in the store of an open board, and is a private board's owner's in its own
(FR-047).

**A member is told of a person only when they share a board with them.** Any other writer or actor reads as
`{ "kind": "person", "id": "member", "name": "A member" }`, and a writer's id that is no one they may be told of
(a name from an adopted bank among them) as `agent` or `system`. The `writer` and `actor` filters match nothing for an
id the member is not told, and answer exactly as for an id that is nobody's, so a filter says nothing of whether such a
person is there.

`todoId` and `project` are shown to a member as their own board routes would show them. **`sessionId` and
`sessionTitle` are shown only for a chat of their own**: other sessions are not theirs to read, whatever board they
worked on.

## Operator

### `GET /status` (O, phase 1)

`{ enabled, backend: { type, state: "ok"|"down"|"open"|"unauthorised", error }, pendingJobs, oldestPendingAt }`

`oldestPendingAt` is when the longest-waiting job was queued. Both count only the jobs of stores the operator may
read, a removal from a private store's namespace among those left out. `backend.error` says what a call to the backend
met by its method and route, and never carries an id, a store or text of any job.

### `POST /adopt` (O, phase 1)

Used by `hundredfold memory adopt <file.jsonl> --namespace <key> [--store company] [--dry-run]`,
which sends the file in batches of 500. The command signs in as `hundredfold pair` does, with a
pairing challenge that proves it controls the instance home, and ends that sign-in when it is done.
Memory must be on. It may have been used already (data-model.md, `memory_stores`).

Request: `{ "store": "company", "namespace": "…", "dryRun": true, "entries": [ {
  "id": "…", "text": "…", "kind"?: "fact", "writer"?: "…", "sessionId"?: "…", "createdAt"?: "…",
  "strength"?: 0.4, "recallCount"?: 2, "lastRecalledAt"?: "…", "archived"?: true, "archivedAt"?: "…" } ] }`

Answer: `{ adopted, skipped, fading, rejected: [ { line, reason } ] }`. `fading` counts live entries
already under the archive floor, which the next sweep would archive; the dry run is where to see it. An id already present is skipped, and so is
one that was deleted for good (its Activity line says so), so a run can be repeated and brings nothing back. Live entries are trusted to be in the backend under their id; archived ones
are not looked for.

A row may also carry `"suggest": { "store": "support", "note"?: "…" }` (phase 4), which files a `move` suggestion with
source `import` and moves nothing. It is filed for a row adopted by this request and for one skipped because its entry is
already in this store and live, so sending a file again adds suggestions; one already open, or rejected while the text said
what it says now, is not filed again. `store` is one the operator may read, else the row is rejected as `suggest names an
unknown store`, in the same words for a private store as for none; a dry run rejects it too. The command sends the field.

A request carries at most 500 entries, and this route alone takes a body of up to 16 MB, from a person only: a session's is held to the 64 KB of every other route. The command
cuts the file at line feeds only. `line` counts from 1 within
the request; the command turns it into the file's line. A row's `id` is 1 to 128 of `A-Z a-z 0-9 . _ : -`, starting
with a letter or digit; `writer` and `sessionId` at most 128 characters; times are ISO 8601, with a zone unless they are
a date alone; `archivedAt` only with `archived: true`; `null` is the same as absent, and other fields are ignored. An id
that belongs to an entry of another store, or is the index copy of another entry, is rejected as `this id is in use`. The command will not run
inside a session. It exits 1 when rows were rejected, and 130 when interrupted.

A store has been given its bank once an entry was adopted into it: a batch with nothing to adopt leaves the namespace
alone. Batches after the first must name the same namespace for the store
(`409 namespace_in_use`, also when the namespace is in use already). The batch that gives the store
its namespace also records the server in use as the one it is indexed on, so the next start does not
index the bank again; later batches leave that alone.

Neither refusal says which store has the id or the namespace. A private store takes no bank: naming one is `store_not_available`, for its members too. Its namespace and its
entries' ids would otherwise be words somebody chose, which `namespace_in_use` and the reason for a rejected id could
then confirm to somebody who guessed them.

### `POST /reindex` (O, phase 1)

For a server that lost its data at the same address, which the gateway cannot notice. (A changed address
is reindexed without being asked.) Used by `hundredfold memory reindex [--store <store>]`, signed in as
`adopt` is.

Request: `{ "store"?: "company" }`; every store without it. Answer: `{ stores, queued }`, how many stores
and entries. Without `store`, **stores the operator cannot read are reindexed too and are not counted**, and the
command says so in those words on every such run, whether or not there are any. Naming one is `store_not_available`.
It sends nothing itself: it queues the live entries that have a copy in the index, and
`GET /status` counts them down. Repeating it before they have run queues nothing twice.

### `POST /moves` (O, phase 4)

`{ "to": "board:support", "ids"?: [], "filter"?: { store, kind, writer, from, to, q, archived }, "dryRun": true, "confirm"?: true }`

Exactly one of `ids` and `filter`; `dryRun` is required. `ids` holds 1 to 5,000. `filter` holds at least one of its fields and
no other: a misspelt one is `400`, not ignored. It takes entries of `store`, or of every store the operator may change.
`from` and `to` are read as `GET /entries` reads them. `archived: true` takes archived entries alone, `false` live ones
alone, and without it both are taken. **`q` takes the entries that hold every word of it, and no others**: the index is not
asked, so it can match fewer entries than `GET /entries` with the same `q`, which adds near ones.

`{ matched, moved, skipped: [ { id, reason } ], sample: [Entry] }` (`sample` at most 20). `matched` is how many the call
would move: of a filter, all that match it, though one call moves at most the first 5,000 by creation time; of `ids`, those
that are not skipped. Entries already in `to` are never matched by a filter, so sending the call again takes the next ones
and finishes one that was cut short. `reason` is `not_found` (no such entry, or one the caller may not read: the same
answer), `already_there`, `not_allowed` (read but not changed by this caller), and for what changed during the run
`changed` (the filter no longer takes it), `confirm_move` (its store became private), `store_closed` or
`store_not_available` (`to`'s did).

A `to` or `filter.store` the caller may not use is `403 store_not_available`, and a `to` that takes nothing new
`409 store_closed`, a dry run included. When any matched entry leaves a private store, a call that is not a dry run and has
no `confirm` answers `409 confirm_move` as a single move does, `readers` and `otherReaders` being those of `to`, and moves
nothing. **A dry run never needs `confirm`**: it answers `readers` and `otherReaders` besides its four fields whenever the
real call will ask. A dry run changes nothing.

The entries are moved in batches, each committed on its own, and who is asking and what they may move is asked again before
each. Each move is recorded in Activity as a single one is. Live updates are one frame for each store with `id: null`.

### Review (P, phase 4)

A suggestion is a proposed move (`move`), a flag on an entry that looks personal (`personal`), or a deposit that repeats an
older entry of its store (`duplicate`). One is open per entry, kind **and target**. It is `stale` once its entry is edited,
moved or archived, and a duplicate once its other entry is.

**It is listed only to whoever may read both the entry's store and its `target`**, and `counts` counts only what is listed.

#### `GET /review?kind=&store=&limit=&cursor=` (P)

`{ suggestions: [ { id, kind, entry, target, source, note } ], counts: { move, personal, duplicate }, nextCursor }`

`entry` is an Entry. `target` is a store id for `move`, the older entry's id for `duplicate` and null for `personal`.
`source` is `import`, `api` or `check`. `store` (repeatable) names stores of the entries, each readable
(`403 store_not_available`), and narrows the counts too; `kind` does not. Newest first; `limit` 50, at most 200.

#### `POST /review/decide` (P)

`{ "decisions": [ { "id", "decision": "accept"|"change"|"reject", "target"? } ], "confirm"? }` → `{ results: [ { id, ok, code? } ] }`,
in the order sent, 1 to 5,000 of them.

`accept` moves the entry to `target`; for a `duplicate` it archives the newer entry, pinned or not. `change` moves it to the
`target` sent instead, and is `bad_request` for a duplicate, with no target or with the entry's own store. `reject` leaves
everything as it is. Deciding takes the right to change the entry, and a move the right to write both stores.

| `code` | when |
|---|---|
| `stale` | nothing left to decide: unknown, decided already, its entry changed since, or no longer this person's to see. One code for all, so it tells nothing |
| `not_allowed` | listed to the decider, who may not change the entry (a viewer) |
| `no_target` | `accept` of a suggestion that names no store |
| `store_not_available` | the store to move to is not one the decider may write; the same for one there is none of |
| `store_closed` | it takes nothing new |
| `bad_request` | above |
| `confirm_move` | the entry's store became private while the decisions were being applied |

When any `accept` or `change` would move an entry out of a private store and there is no `confirm`, the whole request answers
`409 confirm_move` and nothing is done, rejections included. `readers` and `otherReaders` are those of every target such a
move goes to, each person once.
`confirm` covers every decision in the request, not what was shown, so a client must read the stores again before it
sends one.

A rejected suggestion is not raised again, by a check, a file or the API, unless the entry's text changes. Nor does a check
raise again one that was accepted or changed: a flag filed into another store, or a duplicate restored on purpose, is dealt
with. Decisions are
applied in batches, as `POST /moves` is, and announced as one frame for each store with `id: null`.

#### `POST /suggestions` (S, P)

`{ "entryId", "target", "note"? }` → `201 { id }`. It files a `move` suggestion with source `api`. `note` is at most 280
characters (`413 too_long`).

A session may suggest only for entries its scope covers (`404`), a marked one only in its private store
(`403 private_mark`), and names as `target` a store it may read or writes to; any other is `403 store_not_available` in the
same words as none. That includes `personal` and a private store's slug for a session that may only deposit there: a
suggestion is not a deposit, and its answer must not say whether the store exists.
A person needs the right to change the entry (`403 not_allowed`) and may name any store they can read. An archived
entry is `403 not_allowed`, and the entry's own store `400`. The same suggestion again, open or rejected for the same text,
answers that one's id and changes nothing.

### The background checks

While memory is on, the gateway looks at entries a batch at a time and raises suggestions with source `check`. It writes no
Activity line and sends no live update, so whoever saved an entry learns nothing from it.

- **Looks personal** (research R7): live entries of shared stores, against a fixed list of patterns. No model is called.
  An entry of a private store is not read; it is looked at once the store is shared.
- **Duplicate deposit** (R8): a live deposit against older entries of its store: the same words, or, once the deposit is
  indexed, a backend score of at least 0.95 of the score the deposit gets against its own text in the same search. A share,
  because a backend's score has no fixed scale: mem0 adds a keyword score to the likeness and divides, so identical text
  can score 0.5. The entry's text goes to the memory backend and nowhere else. While the backend is down only the same
  words are found, and the rest is compared when it is back.
  A deposit stays due while it is not indexed, while nothing is found and an older entry of its store is not indexed, when
  the search does not answer with its own copy, and when the search fails. It is tried again later, and later still each
  time (from 2 s up to 5 min, as the indexer does), and a failure is logged when its reason changes. Changing or restoring
  the older entry of a pair has the newer compared again.

## Live updates

`company:changed` with `{ entity: "memory", action, id, store }`, sent only to viewers who may read
the store. No text. A move is one frame for each store, neither naming the other. **A change to many entries at once
(the daily sweep, an adoption) is one frame for each store with `id: null`**: read that store's list again.
