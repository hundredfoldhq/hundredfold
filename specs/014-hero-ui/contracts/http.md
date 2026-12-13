# Contract: session context

## `GET /api/sessions/:id/context`

Auth and visibility exactly as `GET /api/sessions/:id` (same middleware; a member or a
department-scoped caller sees what that route lets them see, and gets the same 403/404).

**200**

```jsonc
{
  "sessionId": "string",
  "todos": {
    "main": { "id": "PLT-214", "title": "string", "status": "executing" } | null,
    "others": [ { "id": "string", "title": "string", "status": "string" } ]   // other Todos linking this session, newest link first, max 20
  },
  "engine": {
    "engine": "claude",
    "model": "string",
    "effort": "high" | null,
    "fallback": { "active": false, "chain": ["string"] } | null,
    "profile": "string" | null
  },
  "context": { "usedTokens": 81234, "windowTokens": 200000 } | null,   // null when the engine has not reported
  "teammates": [ { "sessionId": "string", "employee": "string", "title": "string", "status": "running" | "idle" | "error" } ],
  "attachments": [ { "name": "string", "path": "string", "kind": "image" | "file", "size": 123 } ],
  "skills": [ "string" ],
  "spendUsd": 1.23 | null,
  "scheduledSends": [ { "id": "string", "at": "ISO-8601", "preview": "string" } ] | null   // null when send-later is not on main
}
```

- Fields the gateway cannot fill are `null` (objects) or `[]` (lists); the client hides that section.
- No new MCP tool and no new config key.
- **404** unknown session; **403** as `GET /api/sessions/:id`.

Actions stay on their existing routes: Switch uses the existing engine/model switch, Compact now the
existing compaction route, scheduled-send Edit / Send now / Cancel the send-later routes (A4).
