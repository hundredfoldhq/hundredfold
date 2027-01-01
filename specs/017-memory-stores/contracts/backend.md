# Contract: memory backend

`G/memory/backend/types.ts`. The backend is a semantic index. It is never asked who may read what.

```ts
export interface MemoryBackend {
  /** Reachable, and refuses a request with no credential. */
  check(): Promise<{ state: "ok" | "down" | "open" | "unauthorised"; error?: string }>;
  /** Store the text exactly as given. Answers the backend's id. */
  put(namespace: string, entryId: string, text: string): Promise<string>;
  /** Replace the text under an existing ref. `false` when the ref is gone. */
  replace(ref: string, text: string): Promise<boolean>;
  /** A ref that is already gone is success. */
  remove(ref: string): Promise<void>;
  /** Nearest first. `entryId` is what `put` was given, when the backend still has it. */
  search(namespace: string, query: string, limit: number): Promise<Array<{ ref: string; score: number; entryId?: string }>>;
}
```

Rules for a caller: nothing is sent unless the last `check` was `ok`; a hit is used only through
`memory_entries.index_ref`; a hit whose ref no row has is dropped. It is also deleted when its `entryId` names a row that is
`indexed` under a different ref, or archived with no job waiting. While that row is `pending` the hit
is only ignored: it may be the copy being recorded. A hit whose `entryId` has no row is deleted only
when this instance's Activity says that entry was deleted for good: it may be another instance's. When `replace` answers `false`, the entry is
added again with `put`.

## A changed server

`memory_stores.indexed_on` holds a hash of the url (a trailing slash aside) each store is indexed on;
a new API key alone is no change. When a backend's check first passes, each store whose hash differs is
given the new one and, in the same transaction, every live entry it has with an `index_ref` is set
`pending` and a `put` queued. The ref is kept: `replace` on a server that does not have it answers
`false` and the entry is added, and on the same server at a new address it only rewrites the text. One
transaction a store, so a stop halfway leaves the rest to be done. A `delete` queued for the old server
is answered 404 by the new one and is done; the old server keeps its copies. A server that lost its
data at the same url cannot be noticed this way.

## mem0

| method | request |
|---|---|
| `check` | `GET /memories?user_id=hundredfold-check&top_k=1` without a key must answer 401 or 403 (200 is `open`), then with the key 200 (401 or 403 is `unauthorised`) |
| `put` | `POST /memories` `{ messages: [{ role: "user", content: text }], user_id: namespace, infer: false, metadata: { hf_id: entryId } }` → `results[0].id` |
| `replace` | `PUT /memories/{ref}` `{ text }`; 404 is `false` |
| `remove` | `DELETE /memories/{ref}`; 404 is success |
| `search` | `POST /search` `{ query, filters: { user_id: namespace }, top_k: limit }` |

mem0's ids are UUIDs, and it answers a `PUT` on anything else with 502, not 404. So for a ref that is not a
UUID, such as the id of an adopted entry, `replace` answers `false` and `remove` returns, both without a
request: the entry is added with `put` and its new id recorded. This is the mem0 adapter's rule alone; another
backend's ids may have another shape.

`X-API-Key` on every call. 10 s timeout. No retries here: the outbox retries. Errors are reported
without request bodies, so no entry text or key reaches the log. `check` runs at start, every 60 s,
and after any 401 or connection error. It goes on while the last one was `ok`: a server restarted
with auth off between two calls fails neither, and would otherwise be sent entry text and the key
until something else went wrong. That leaves at most 60 s in which it can be.
