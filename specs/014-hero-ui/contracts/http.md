# Contract: session inspector

The inspector reads three routes. Two exist and are used unchanged:

- `GET /api/sessions/:id/context-usage` (`packages/hundredfold/src/gateway/session-context-api.ts:29,199`;
  client `packages/web/src/lib/api-context-usage.ts:47`): the context meter and Compact now,
  including its availability and refusal reasons.
- `GET /api/sessions/:id/children` (`packages/hundredfold/src/gateway/api.ts:2400-2401`): the session tree.

`GET /api/sessions/:id/context` is **not** this route: it is the message window around a search hit
(`api.ts:2409-2414`) and keeps its meaning.

## New: `GET /api/sessions/:id/inspector`

Auth and visibility exactly as `GET /api/sessions/:id` (same checks; a member or a
department-scoped caller gets the same 403/404 that route gives).

**200**

```jsonc
{
  "sessionId": "string",
  "todos": {
    "main": { "id": "string", "title": "string", "status": "string" } | null,
    "others": [ { "id": "string", "title": "string", "status": "string" } ]   // other Todos linking this session, newest link first, max 20; a board walk's own turn also lists the Todos its tick names (the decisions it carried out or refused), after its links, for as long as the walk's log keeps that tick (trimmed to its newest 2000 ticks past 2 MB)
  },
  "engine": {
    "engine": "string",
    "model": "string" | null,
    "effort": "string" | null,
    "fallback": { "active": false, "chain": ["string"] } | null,
    "profile": "string" | null
  },
  "attachments": [ { "name": "string", "url": "string", "kind": "image" | "file", "size": 123 } ],
  "skills": [ "string" ],
  "mcpServers": [ "string" ],          // the MCP servers the gateway attaches for this session
  "spendUsd": 1.23 | null,
  "scheduledSends": [ { "id": "string", "at": "ISO-8601", "preview": "string" } ] | null   // pending sends to this chat, earliest first, as GET /api/sessions/:id/scheduled-messages lists them to this caller; null where that route would refuse the caller
}
```

- Unknown objects are `null` and unknown lists `[]`; the client hides that section.
- `attachments[].url` is the gateway file address the `view:` tab kind accepts.
- No MCP tool and no config key.
- **404** unknown session; **403** as `GET /api/sessions/:id`.

Actions use their existing routes: Switch the engine/model switch, Compact now the compaction route,
and scheduled-send Edit / Send now / Cancel the send-later routes (D16).
