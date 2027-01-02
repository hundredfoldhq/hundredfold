import { describe, expect, it } from "vitest"

import { decodeGatewayEvent } from "./index.js"

describe("decodeGatewayEvent", () => {
  it("accepts a local speech install frame, with or without a reason, and rejects an unknown state", () => {
    const failed = { state: "failed", progress: 0.4, reason: "disk full" }
    expect(decodeGatewayEvent({ event: "voice:install", payload: failed })).toEqual({ event: "voice:install", payload: failed })
    expect(decodeGatewayEvent({ event: "voice:install", payload: { state: "installing", progress: 0.5 } })).not.toBeNull()
    expect(decodeGatewayEvent({ event: "voice:install", payload: { state: "halfway", progress: 0.5 } })).toBeNull()
    expect(decodeGatewayEvent({ event: "voice:install", payload: { state: "ready" } })).toBeNull()
  })

  it("accepts the two app frames and rejects ones that name no app or level", () => {
    for (const payload of [{}, { id: "meal-prep" }]) expect(decodeGatewayEvent({ event: "apps:changed", payload })).toEqual({ event: "apps:changed", payload })
    expect(decodeGatewayEvent({ event: "apps:changed", payload: { id: 3 } })).toBeNull()
    const notice = { appId: "meal-prep", message: "done", level: "warning" }
    expect(decodeGatewayEvent({ event: "app:notice", payload: notice })).toEqual({ event: "app:notice", payload: notice })
    expect(decodeGatewayEvent({ event: "app:notice", payload: { ...notice, level: "loud" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "app:notice", payload: { message: "done", level: "info" } })).toBeNull()
  })

  it("accepts a board hook run frame and rejects one with a missing field", () => {
    const payload = { id: "bhr_1", hook: "review-merge", status: "running" }
    expect(decodeGatewayEvent({ event: "hooks:run", payload })).toEqual({ event: "hooks:run", payload })
    expect(decodeGatewayEvent({ event: "hooks:run", payload: { id: "bhr_1", hook: "review-merge" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "hooks:run", payload: { ...payload, status: 3 } })).toBeNull()
  })

  it("accepts a compaction frame with or without its sizes, and rejects a malformed one", () => {
    const payload = { sessionId: "s-1", preTokens: 182_000, postTokens: 31_000 }
    expect(decodeGatewayEvent({ event: "session:compacted", payload })).toEqual({ event: "session:compacted", payload })
    expect(decodeGatewayEvent({ event: "session:compacted", payload: { sessionId: "s-1" } })).toEqual({
      event: "session:compacted",
      payload: { sessionId: "s-1" },
    })
    expect(decodeGatewayEvent({ event: "session:compacted", payload: { sessionId: "s-1", postTokens: "31k" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "session:compacted", payload: { postTokens: 31_000 } })).toBeNull()
  })

  it("accepts a thinking delta naming its block, and rejects a block id that is not a number", () => {
    const payload = { sessionId: "s-1", type: "thinking", content: "Looking at the", streamBlock: 3 }
    expect(decodeGatewayEvent({ event: "session:delta", payload })).toEqual({ event: "session:delta", payload })
    expect(decodeGatewayEvent({ event: "session:delta", payload: { ...payload, streamBlock: "3" } })).toBeNull()
  })

  it("accepts a queue frame naming every withdrawn message, and rejects a malformed list", () => {
    const payload = { sessionId: "s-1", sessionKey: "k", depth: 0, withdrawnMessageIds: ["m-1", "m-2"] }
    expect(decodeGatewayEvent({ event: "queue:updated", payload })).toEqual({ event: "queue:updated", payload })
    expect(decodeGatewayEvent({ event: "queue:updated", payload: { ...payload, withdrawnMessageIds: "m-1" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "queue:updated", payload: { ...payload, withdrawnMessageIds: ["m-1", 2] } })).toBeNull()
  })

  it("accepts a scheduled-messages frame naming the target session, and rejects one without it", () => {
    const payload = { sessionId: "s-1" }
    expect(decodeGatewayEvent({ event: "scheduled-messages:updated", payload })).toEqual({ event: "scheduled-messages:updated", payload })
    expect(decodeGatewayEvent({ event: "scheduled-messages:updated", payload: {} })).toBeNull()
    expect(decodeGatewayEvent({ event: "scheduled-messages:updated", payload: { sessionId: 4 } })).toBeNull()
  })

  it("accepts the status a session reports while its background sub-agents work", () => {
    const payload = {
      sessionId: "s-1",
      transportState: "running",
      status: "running",
      backgroundActivity: {
        activeStreams: 0,
        activeAgents: 0,
        backgroundAgents: 2,
        backgroundRerun: false,
        lastActivityAt: "2026-10-01T20:00:00.000Z",
      },
    }
    expect(decodeGatewayEvent({ event: "session:background", payload })).toEqual({ event: "session:background", payload })
    expect(decodeGatewayEvent({
      event: "session:background",
      payload: { ...payload, backgroundActivity: { ...payload.backgroundActivity, backgroundRerun: "yes" } },
    })).toBeNull()
  })

  it("no longer decodes the removed experiments:changed event", () => {
    expect(decodeGatewayEvent({
      event: "experiments:changed",
      payload: { id: "experiment-1", action: "created" },
    })).toBeNull()
  })

  it("accepts video media in session attachment events", () => {
    expect(decodeGatewayEvent({
      event: "session:attachment",
      payload: {
        sessionId: "session-1",
        id: "message-1",
        content: "Demo",
        media: [{ type: "video", url: "/api/files/video-1", mimeType: "video/mp4" }],
        timestamp: 1,
      },
    })).not.toBeNull()
  })

  it("accepts a sprint change and rejects one without an id", () => {
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "sprint", action: "started", id: "spr_0123456789ab" } })).not.toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "sprint", action: "started" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "calendar", owner: "@operator", kind: "block" } })).not.toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "calendar", owner: "@operator" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "access" } })).not.toBeNull()
  })

  it("accepts a memory change of one entry or of many, and rejects one that names no store", () => {
    const change = (payload: Record<string, unknown>) => decodeGatewayEvent({ event: "company:changed", payload: { entity: "memory", action: "archived", ...payload } })
    expect(change({ id: "mem_0123456789ab", store: "company" })).not.toBeNull()
    expect(change({ id: null, store: "company" })).not.toBeNull()
    expect(change({ store: "company" })).toBeNull()
    expect(change({ id: null })).toBeNull()
  })

  it("accepts a project change and rejects one that does not say whose department it is", () => {
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "project", action: "created", id: "prj_0123456789ab", department: "platform" } })).not.toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "project", action: "created", id: "prj_0123456789ab" } })).toBeNull()
  })

  it("accepts a member's removed frame, which names only the Todo, and still requires a version on every other Todo change", () => {
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "todo", action: "removed", id: "todo-1" } })).not.toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "todo", action: "removed", id: "todo-1", version: "3" } })).toBeNull()
    expect(decodeGatewayEvent({ event: "company:changed", payload: { entity: "todo", action: "updated", id: "todo-1" } })).toBeNull()
  })

  it("rejects non-JSON values nested in company Todo snapshots", () => {
    expect(decodeGatewayEvent({
      event: "company:changed",
      payload: {
        entity: "todo",
        action: "updated",
        id: "todo-1",
        version: 2,
        value: { score: Number.POSITIVE_INFINITY },
      },
    })).toBeNull()
  })

  describe("a board member's chat frames", () => {
    const changed = { id: "c-1", action: "completed", title: null, status: "idle", lastActivity: "2026-12-01T10:00:00.000Z", archived: false, stopped: null, closed: false }

    it("accepts exactly the fields the gateway sends of a chat that changed", () => {
      expect(decodeGatewayEvent({ event: "chat:changed", payload: changed })).not.toBeNull()
      const stopped = { ...changed, status: "error", error: "It could not run", stopped: { by: "owner", reason: "turned-off", at: "2026-12-01T10:00:00.000Z" } }
      expect(decodeGatewayEvent({ event: "chat:changed", payload: stopped })).toEqual({ event: "chat:changed", payload: stopped })
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { id: "c-1", action: "deleted" } })).not.toBeNull()
    })

    it("rejects a chat frame that carries anything more, or a value the gateway never sends", () => {
      for (const extra of [{ engine: "claude" }, { sessionId: "s-1" }, { cost: 1 }, { cwd: "/srv/x" }, { toolName: "Bash" }]) {
        expect(decodeGatewayEvent({ event: "chat:changed", payload: { ...changed, ...extra } })).toBeNull()
        expect(decodeGatewayEvent({ event: "chat:delta", payload: { id: "c-1", type: "text", content: "Hi", ...extra } })).toBeNull()
      }
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { id: "c-1", action: "deleted", status: "idle" } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { ...changed, action: "exploded" } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { ...changed, status: "thinking" } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { ...changed, stopped: { by: "alice", reason: "stopped", at: "x" } } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { ...changed, stopped: { by: "you", reason: "stopped", at: "x", note: "n" } } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:changed", payload: { id: "c-1", action: "completed" } })).toBeNull()
    })

    it("accepts the words an agent writes, placed or not, and no other kind of delta", () => {
      for (const payload of [
        { id: "c-1", type: "text", content: "Hel" },
        { id: "c-1", type: "text", content: "lo", streamBlock: 2, offset: 3 },
        { id: "c-1", type: "text_snapshot", content: "Hello", streamBlock: 2, offset: 0 },
        { id: "c-1", type: "error", content: "could not run" },
      ]) expect(decodeGatewayEvent({ event: "chat:delta", payload })).toEqual({ event: "chat:delta", payload })
      for (const type of ["thinking", "tool_use", "tool_result", "status", "context", "block"]) {
        expect(decodeGatewayEvent({ event: "chat:delta", payload: { id: "c-1", type, content: "x" } })).toBeNull()
      }
      expect(decodeGatewayEvent({ event: "chat:delta", payload: { id: "c-1", type: "text", content: "x", offset: "0" } })).toBeNull()
      expect(decodeGatewayEvent({ event: "chat:delta", payload: { type: "text", content: "x" } })).toBeNull()
    })
  })
})
