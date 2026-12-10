import { describe, expect, it } from "vitest"
import type { Message } from "@/lib/conversations"
import type { QueueItem } from "@/lib/api"
import { placeStartedTurnMessages, splitParkedMessages } from "../parked-messages"
import type { QueuedMessage } from "../use-session-queue"

const row = (id: string, extra: Partial<Message> = {}): Message => ({ id, role: "user", content: id, timestamp: 1, ...extra })
const ids = (messages: Message[]) => messages.map((m) => m.id)
const queued = (entries: Array<[string, number]>): ReadonlyMap<string, QueuedMessage> =>
  new Map(entries.map(([id, position]) => [id, { item: { id: `q-${id}` } as QueueItem, position }]))

describe("splitParkedMessages", () => {
  it("leaves the list alone when nothing waits", () => {
    const messages = [row("a"), row("b")]
    const { thread, parked } = splitParkedMessages(messages, new Map())
    expect(thread).toBe(messages)
    expect(parked).toEqual([])
  })

  it("holds queued rows below the thread in queue position, then this view's unacknowledged sends in send order", () => {
    const messages = [row("u1"), row("late-local", { behindTurn: true }), row("q2"), row("tool", { role: "assistant" }), row("q1")]
    const { thread, parked } = splitParkedMessages(messages, queued([["q1", 1], ["q2", 2]]))
    expect(ids(thread)).toEqual(["u1", "tool"])
    expect(ids(parked)).toEqual(["q1", "q2", "late-local"])
  })

  it("never holds a row whose turn started, even while a stale queue read still lists it as pending", () => {
    const messages = [row("u1"), row("answer", { role: "assistant" }), row("q2", { turnStarted: true })]
    const { thread, parked } = splitParkedMessages(messages, queued([["q2", 1]]))
    expect(ids(thread)).toEqual(["u1", "answer", "q2"])
    expect(parked).toEqual([])
  })
})

describe("placeStartedTurnMessages", () => {
  it("moves the delivered rows to the end, in their own order, and stops holding them", () => {
    const messages = [row("u1"), row("q2", { behindTurn: true }), row("tool", { role: "assistant" }), row("answer", { role: "assistant" })]
    const placed = placeStartedTurnMessages(messages, ["q2"], new Map())
    expect(ids(placed)).toEqual(["u1", "tool", "answer", "q2"])
    expect(placed.at(-1)!.behindTurn).toBeUndefined()
    expect(placed.at(-1)!.turnStarted).toBe(true)
  })

  it("finds a row by the local id it was sent under", () => {
    const placed = placeStartedTurnMessages([row("local-2", { behindTurn: true }), row("answer")], ["c2"], new Map([["c2", "local-2"]]))
    expect(ids(placed)).toEqual(["answer", "local-2"])
  })

  it("marks a delivered row that is already last as started, and returns the same list once it is", () => {
    const messages = [row("a"), row("b")]
    const placed = placeStartedTurnMessages(messages, ["b"], new Map())
    expect(ids(placed)).toEqual(["a", "b"])
    expect(placed[1].turnStarted).toBe(true)
    expect(placeStartedTurnMessages(placed, ["b"], new Map())).toBe(placed)
    expect(placeStartedTurnMessages(messages, [], new Map())).toBe(messages)
  })

  it("lets the oldest held send stand in for an id it cannot find, one for one", () => {
    const messages = [row("h1", { behindTurn: true }), row("h2", { behindTurn: true }), row("answer")]
    const placed = placeStartedTurnMessages(messages, ["unknown"], new Map())
    expect(ids(placed)).toEqual(["h2", "answer", "h1"])
    expect(placed[0].behindTurn).toBe(true)
  })

  it("never takes a held send already acknowledged under another id as a stand-in", () => {
    // Another device's message starts a turn while this view's own send, already acknowledged as c2, still waits.
    const messages = [row("local-2", { behindTurn: true }), row("answer")]
    expect(placeStartedTurnMessages(messages, ["from-elsewhere"], new Map([["c2", "local-2"]]))).toBe(messages)
  })

  it("moves nothing for an unknown id when nothing is held", () => {
    const messages = [row("a"), row("b")]
    expect(placeStartedTurnMessages(messages, ["unknown"], new Map())).toBe(messages)
  })
})
