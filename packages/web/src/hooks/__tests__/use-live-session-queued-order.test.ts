/**
 * useLiveSession: messages sent while a turn runs. Each waits below the turn it
 * was sent behind, and moves into the thread when the turn that reads it starts,
 * so the live transcript reads in delivery order: the gateway's order after a reload.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act } from "@testing-library/react"

const getSession = vi.fn()
const getSessionMessages = vi.fn()
vi.mock("@/lib/api", () => ({
  api: {
    getSession: (id: string, options?: unknown) => getSession(id, options),
    getSessionMessages: (id: string, options: unknown) => getSessionMessages(id, options),
  },
}))

import { __clearLiveSessionSnapshotCacheForTests, useLiveSession } from "../use-live-session"
import { splitParkedMessages } from "@/components/chat/parked-messages"
import type { Message } from "@/lib/conversations"
import type { QueueItem } from "@/lib/api"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"

function makeBus() {
  let listener: GatewayEventListener | null = null
  const subscribe = (fn: GatewayEventListener) => {
    listener = fn
    return () => { listener = null }
  }
  const emit = (event: string, payload: unknown) => listener?.({ event, payload } as GatewayEvent)
  return { subscribe, emit }
}

const user = (id: string, content: string): Message => ({ id, role: "user", content, timestamp: 1 })

/** What the transcript shows, top to bottom: the thread, then what waits below it (no queue rows known yet). */
function shown(messages: Message[]): string[] {
  const { thread, parked } = splitParkedMessages(messages, new Map())
  return [...thread, ...parked].map((m) => (m.toolCall ? `tool: ${m.toolCall}` : `${m.role}: ${m.content}`))
}

beforeEach(() => {
  getSession.mockReset()
  getSessionMessages.mockReset()
  __clearLiveSessionSnapshotCacheForTests()
})

async function runningSession() {
  getSession.mockResolvedValue({ status: "idle", messages: [] })
  const bus = makeBus()
  const hook = renderHook(() => useLiveSession("s1", { subscribe: bus.subscribe }))
  await act(async () => { await Promise.resolve() })
  act(() => {
    hook.result.current.beginSend(user("u1", "one"))
    hook.result.current.adoptSent("u1", { messageId: "c1" })
  })
  act(() => { bus.emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c1"] }) })
  act(() => { bus.emit("session:delta", { sessionId: "s1", type: "tool_use", toolName: "Bash", toolId: "t1" }) })
  return { ...bus, result: hook.result }
}

describe("messages queued during a running turn, live", () => {
  it("wait below the running turn and enter the thread, in delivery order, when the turn that reads them starts", async () => {
    const { emit, result } = await runningSession()

    // Two messages queued while turn one runs; turn one keeps working after both.
    act(() => {
      result.current.beginSend(user("u2", "two"), { behindTurn: true })
      result.current.adoptSent("u2", { messageId: "c2" })
    })
    act(() => {
      result.current.beginSend(user("u3", "three"), { behindTurn: true })
      result.current.adoptSent("u3", { messageId: "c3" })
    })
    act(() => { emit("session:delta", { sessionId: "s1", type: "tool_use", toolName: "Read", toolId: "t2" }) })
    expect(shown(result.current.messages)).toEqual(["user: one", "tool: Bash", "tool: Read", "user: two", "user: three"])

    await act(async () => { emit("session:completed", { sessionId: "s1", result: "answer one" }); await Promise.resolve() })
    expect(shown(result.current.messages)).toEqual(["user: one", "tool: Bash", "tool: Read", "assistant: answer one", "user: two", "user: three"])

    act(() => { emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c2"] }) })
    act(() => { emit("session:delta", { sessionId: "s1", type: "tool_use", toolName: "Grep", toolId: "t3" }) })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "answer two" }); await Promise.resolve() })
    act(() => { emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c3"] }) })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "answer three" }); await Promise.resolve() })

    // The list itself, not only the view of it, is in delivery order, and nothing is held back any more.
    expect(result.current.messages.map((m) => (m.toolCall ? `tool: ${m.toolCall}` : `${m.role}: ${m.content}`))).toEqual([
      "user: one", "tool: Bash", "tool: Read", "assistant: answer one",
      "user: two", "tool: Grep", "assistant: answer two",
      "user: three", "assistant: answer three",
    ])
    expect(result.current.messages.some((m) => m.behindTurn)).toBe(false)
  })

  it("a queued send does not move the running turn's start: its answer replaces its own streamed text, once", async () => {
    const { emit, result } = await runningSession()
    // A late tool call freezes the streamed text into a row of turn one; then the message is queued.
    act(() => { emit("session:delta", { sessionId: "s1", type: "text", content: "All done." }) })
    act(() => { emit("session:delta", { sessionId: "s1", type: "tool_use", content: "Using read", toolName: "read" }) })
    act(() => { result.current.beginSend(user("u2", "two"), { behindTurn: true }) })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "All done." }); await Promise.resolve() })

    const texts = result.current.messages.filter((m) => m.role === "assistant" && !m.toolCall).map((m) => m.content)
    expect(texts).toEqual(["All done."])
    expect(shown(result.current.messages).at(-1)).toBe("user: two")
  })

  it("a turn that starts before the send's request answers takes the oldest message waiting behind the turn", async () => {
    const { emit, result } = await runningSession()
    act(() => { result.current.beginSend(user("u2", "two"), { behindTurn: true }) })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "answer one" }); await Promise.resolve() })
    // The gateway's id for "two" is not known here yet.
    act(() => { emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c2"] }) })
    expect(result.current.messages.map((m) => m.content).slice(-2)).toEqual(["answer one", "two"])
    expect(result.current.messages.at(-1)!.behindTurn).toBeUndefined()
  })

  it("a queued send that fails stays where it was typed and leaves the running turn running", async () => {
    const { result } = await runningSession()
    act(() => { result.current.beginSend(user("u2", "two"), { behindTurn: true }) })
    act(() => { result.current.failSend("transport aborted") })
    const failed = result.current.messages.find((m) => m.id === "u2")!
    expect(failed.sendState).toBe("failed")
    expect(failed.behindTurn).toBeUndefined()
    expect(result.current.loading).toBe(true)
    expect(result.current.turnPending).toBe(true)
  })

  it("a message whose turn started stays in the thread while the queue read still lists it as pending", async () => {
    const { emit, result } = await runningSession()
    act(() => {
      result.current.beginSend(user("u2", "two"), { behindTurn: true })
      result.current.adoptSent("u2", { messageId: "c2" })
    })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "answer one" }); await Promise.resolve() })
    act(() => { emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c2"] }) })
    // The queue read failed or has not answered: it still lists "two" (under its local id, via the alias) as pending.
    const stale = new Map([["u2", { item: { id: "q2" } as QueueItem, position: 1 }]])
    const { thread, parked } = splitParkedMessages(result.current.messages, stale)
    expect(thread.map((m) => m.content).slice(-2)).toEqual(["answer one", "two"])
    expect(parked).toEqual([])
  })

  it("after a stop, a send-now turn reconciles only its own rows, not the stopped turn's", async () => {
    const { emit, result } = await runningSession()
    // The stopped turn froze its interim text into a row.
    act(() => { emit("session:delta", { sessionId: "s1", type: "text", content: "All done." }) })
    act(() => { emit("session:delta", { sessionId: "s1", type: "tool_use", content: "Using read", toolName: "read" }) })
    act(() => { emit("session:stopped", { sessionId: "s1" }) })
    // turnPending survives the stop, so the next send goes in behind it.
    act(() => {
      result.current.beginSend(user("u2", "two"), { behindTurn: true })
      result.current.adoptSent("u2", { messageId: "c2" })
    })
    act(() => { emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c2"] }) })
    await act(async () => { emit("session:completed", { sessionId: "s1", result: "All done." }); await Promise.resolve() })

    const rows = result.current.messages.map((m) => (m.toolCall ? `tool: ${m.toolCall}` : `${m.role}: ${m.content}`))
    // The stopped turn keeps its own text; the new turn's answer follows the message it answers.
    expect(rows.filter((r) => r === "assistant: All done.")).toHaveLength(2)
    expect(rows.slice(-2)).toEqual(["user: two", "assistant: All done."])
  })

  it("a direct send whose whole turn arrives in one batch reconciles from its own start: one copy of the answer", async () => {
    getSession.mockResolvedValue({ status: "idle", messages: [] })
    const { subscribe, emit } = makeBus()
    const { result } = renderHook(() => useLiveSession("s1", { subscribe }))
    await act(async () => { await Promise.resolve() })
    act(() => {
      result.current.beginSend(user("u1", "one"))
      result.current.adoptSent("u1", { messageId: "c1" })
    })
    // Started, the streamed text, the tool call that freezes it, and the completion, before React runs any update.
    await act(async () => {
      emit("session:started", { sessionId: "s1", userTurn: true, messageIds: ["c1"] })
      emit("session:delta", { sessionId: "s1", type: "text", content: "All done." })
      emit("session:delta", { sessionId: "s1", type: "tool_use", content: "Using read", toolName: "read" })
      emit("session:completed", { sessionId: "s1", result: "All done." })
      await Promise.resolve()
    })
    const rows = result.current.messages.map((m) => (m.toolCall ? `tool: ${m.toolCall}` : `${m.role}: ${m.content}`))
    expect(rows.filter((r) => r === "assistant: All done.")).toHaveLength(1)
    expect(rows[0]).toBe("user: one")
  })
})
