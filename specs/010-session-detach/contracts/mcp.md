# MCP Contract: Session Detach

## stop_session

`{ sessionId: string, detach?: boolean }`

- `detach` omitted: today's stop, unchanged.
- `detach: true`: `POST /api/sessions/<caller>/detach { childSessionId: sessionId }`. The caller's own id means all. The session is not stopped.
  - Returns `{ action: "detached", detached: [...], hint }`.
  - The hint says the child keeps running, that deliberate messages from it still arrive, and how to re-attach.
- `detach: false`: `POST /api/sessions/<caller>/reattach`.
  - Returns `{ action: "reattached" | "already-attached", child, hint }`.
  - With the caller's own id (re-attach all) it returns `{ action, children: [<the child shape above, one per child>], hint }` instead of `child`, mirroring http.md.
- Refusals pass through with the gateway's reason (the 409 names the blocking Todos).

## spawn_session, delegate_task

`notifyParent?: boolean`, a bare boolean with no description, forwarded when it is a boolean.
The result hint replaces "reply wakes you" with "it will not wake you; read_session or its Todo
when you want the result".

## Manifest

The tool count stays 52. The token arithmetic is in plan.md.
