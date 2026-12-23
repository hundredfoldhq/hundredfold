# Research: Memory Stores

mem0 was read at `50d6f4435` (2026-12-08): `server/main.py`, `mem0/memory/main.py`,
`mem0/vector_stores/pgvector.py`.

## R1. What mem0's REST server offers

| Need | mem0 | Consequence |
|---|---|---|
| Credential | on by default; `X-API-Key` (per-user keys, or a legacy admin key); `AUTH_DISABLED=true` opens everything | the adapter sends `X-API-Key`, and proves at start that a request without it is refused |
| What a key limits | nothing per `user_id` | only the gateway may hold one |
| Raw add | `POST /memories` with `infer: false` embeds and inserts each message. No model call, no comparison, no duplicate check | a deposit is truly blind |
| Default add | with `infer` true: reads the ten nearest entries, extracts with a model, skips exact duplicates by hash | would make a deposit depend on the store. Never used |
| Move | `PUT /memories/{id}` takes text, metadata and expiry; identity keys in metadata are dropped | a move is add, then delete |
| List | `GET /memories`, at most 1,000 rows, no offset | listing and adopting a large bank cannot use it |
| Search | `POST /search` with `filters`, `top_k`, `threshold` | one request per store, results merged |
| Delete | `DELETE /memories/{id}` | used |
| Missing id | 404 with "not found" for update and delete | deleting twice is success |
| What stays after a change | update and delete write the old text to mem0's history table, and update logs the new text at info level (`mem0/memory/main.py:2052-2142`) | mem0 keeps text we have removed. Stated in plan §6 and the docs |

## R2. Keeping ids across moves

Options: (a) write to mem0's Postgres directly; (b) let the id change and remap lifecycle rows;
(c) one shared `user_id` with the store in metadata, which `PUT` can change; (d) our own id, with
the backend's as a column.

(a) ties Hundredfold to one vector store's table layout and a second credential. (b) breaks links
to entries. (c) keeps ids but gives up mem0's own separation and needs every adopted entry
rewritten. **Chosen: (d).** Adopted entries use their existing id as ours, so nothing changes for
them either. `PUT` re-embeds even when the text is unchanged, so (c) would be no cheaper per move.

## R3. Recall quality in small stores

pgvector with an HNSW index filters after the index scan, so a store holding 1% of a bank can get
few or no rows back for a small `top_k`. mem0 creates that index when configured with `hnsw`.
Asking for `3 × limit` helps but does not guarantee it. FTS5 over the gateway's own rows is exact
about stores, so its hits fill the gap. The docs recommend a pgvector with iterative scans for
banks over about 10,000 entries.

## R4. Telling a running session something

Read per engine: claude appends the system prompt at each launch and takes the refresh; codex and
hermes take the refresh; opencode, musecode (which uses opencode's builder), pi, grok and
antigravity read the system prompt on a fresh conversation only and never read the refresh. The
turn's own message reaches all of them, and `promptForEngine` already adds two notices there. A
slash command must reach the engine as written, so it neither carries nor uses up a notice.

opencode gives the system prompt again after its own compaction, and Claude keeps
it across one, so the Memory section survives both.

## R5. Who a shell is

`HUNDREDFOLD_GATEWAY_TOKEN` and `HUNDREDFOLD_SESSION_ID` are in a session's shell. The capability
is not: it goes only to the MCP server. So today a command line tool can either act as the
operator (bearer alone) or be refused (session header without capability). Options: (a) trust the
session id alone, which any session can forge by accident or on purpose; (b) mint a
memory-only token; (c) give the shell its own session's capability. **Chosen: (c)**: no new
credential type, works on every route, and grants nothing the session's tools do not already have.
Engines' own config files that must not carry it (noted in `G/engines/grok-mcp.ts:64`) still do not.

## R6. Decay

An instance may already keep strengths and recall counts beside mem0. Any curve can be adopted by
importing its current value as `base` at the moment of import, after which ours applies. Storing
`base` and `at` and computing the rest keeps reads honest between sweeps and needs one SQL
expression (`pow` is compiled into the bundled SQLite; the schema task tests for it).

## R7. Finding personal-looking entries (phase 4)

A check by a model would send entry text to a provider and spend. A fixed list of patterns (a
first-person possessive with a family, health, money, address or birthday term; phone numbers;
bank-card and identity-number shapes) is free, private and explainable, and only suggests.
Precision is measured on a fixture set before it ships: at least 80% flagged correctly.

## R8. Duplicate deposits

Exact duplicates by normalised text hash, and near ones by asking the backend for the nearest
entries in the same store with a high score. Run in the background over deposits, never in the
request, so a deposit's answer and timing do not depend on it.
