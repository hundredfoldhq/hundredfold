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
})
