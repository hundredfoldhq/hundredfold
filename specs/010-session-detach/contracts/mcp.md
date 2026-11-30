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
The result carries `notifyParent: false` and a hint that replaces "reply wakes you" when the gateway's
response says the caller is detached from the session ("you are not listening to it; read_session or its
Todo when you want the result", and how to re-attach). The hint is built from the response, not from the
argument: a landing or a replay can find the caller detached already, and a flag the gateway did not store
is not announced.

A non-boolean `notifyParent` or `detach` is refused with "<name> must be a boolean", never "is required".

## Manifest

The tool count stays 52. The token arithmetic is in plan.md.
