import { NOTE_CLOSE } from "@hundredfold/gateway-events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { blocks, paragraph, StandIn, textIn } from "@/lib/notes-live/__tests__/stand-in"
import { NoteSession } from "../human/session"
import { holdNote } from "../human/sessions"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function open() {
  const gateway = new StandIn()
  gateway.doc.transact(() => paragraph(gateway.doc, "a", "Beans."))
  const dismiss = vi.fn(async () => {})
  const session = new NoteSession("n1", { openSocket: gateway.open, url: () => "ws://note", dismiss })
  gateway.run()
  const type = (words: string) => {
    for (const ch of words) {
      session.actions.act()
      const text = textIn(session.snapshot.doc, "a")
      text.insert(text.length, ch)
      session.actions.settle()
    }
  }
  return { gateway, session, dismiss, type }
}

describe("a note held open", () => {
  it("offers what the gateway hands back letter by letter as one, and dismisses every part", () => {
    const { gateway, session, dismiss } = open()
    gateway.notice({ type: "unplaced", items: [{ id: "1", block: "a", text: "T" }] })
    gateway.notice({ type: "unplaced", items: [{ id: "2", block: "a", text: "w" }, { id: "3", block: "b", text: "Pegs" }] })
    gateway.run()
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["Tw", "Pegs"])

    session.dismiss(session.snapshot.offers[0]!.key)
    expect(dismiss.mock.calls).toEqual([["n1", "1"], ["n1", "2"]])
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["Pegs"])
    session.close()
  })

  it("does not run together words handed back whole, though typed in one block", () => {
    const { gateway, session } = open()
    gateway.notice({ type: "unplaced", items: [{ id: "1", block: "a", text: "apples" }, { id: "2", block: "a", text: "Tomorrow" }] })
    gateway.run()
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["apples", "Tomorrow"])
    session.close()
  })

  it("asks for what is being composed before it gathers the words of a note that ends", async () => {
    const { gateway, session } = open()
    const doc = session.snapshot.doc
    session.onFinish(() => textIn(doc, "a").insert(0, "composing "))
    gateway.connection.toGateway.length = 0
    gateway.end(NOTE_CLOSE.denied)
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["composing "])
    session.close()
  })

  it("keeps the offer over the reload a refusal asks for", async () => {
    const { gateway, session, type } = open()
    gateway.refuses = { type: "refused", why: "large" }
    type("x")
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    gateway.run()
    expect(session.snapshot.reloaded).toBe("large")
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["x"])
    expect(session.snapshot.link.status).toBe("live")
    session.close()
  })

  it("forgets the note, and keeps the words, once it may not be read", async () => {
    const { gateway, session, type } = open()
    gateway.commits = false
    type("ab")
    gateway.connection.toGateway.length = 0
    gateway.end(NOTE_CLOSE.denied)
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(blocks(session.snapshot.doc).size).toBe(0)
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["ab"])
    session.close()
  })
})

describe("the notes held", () => {
  it("connects anew when a note that had ended, kept for its words, is looked at again", async () => {
    const { gateway, session, type } = open()
    const first = holdNote("n2", () => session)
    gateway.commits = false
    type("z")
    gateway.connection.toGateway.length = 0
    gateway.end(NOTE_CLOSE.worn)
    gateway.run()
    first.release()
    await vi.advanceTimersByTimeAsync(0)
    const before = gateway.connections.length
    const again = holdNote("n2", () => { throw new Error("made a second time") })
    gateway.run()
    expect(gateway.connections.length).toBe(before + 1)
    expect(again.session.snapshot.link.status).toBe("live")
    expect(again.session.snapshot.offers.map((offer) => offer.words)).toEqual(["z"])
    again.session.dismiss(again.session.snapshot.offers[0]!.key)
    again.release()
    await vi.advanceTimersByTimeAsync(0)
  })

  it("is kept while anything is unsaved, and warns before the page is left", async () => {
    const { gateway, session, type } = open()
    const first = holdNote("n1", () => session)
    gateway.commits = false
    type("y")
    first.release()
    await vi.advanceTimersByTimeAsync(0)
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(leaving()).toBe(true)
    const again = holdNote("n1", () => { throw new Error("made a second time") })
    expect(again.session).toBe(session)
    again.release()

    gateway.commits = true
    gateway.run()
    gateway.commit()
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(leaving()).toBe(false)
    const after = open()
    expect(holdNote("n1", () => after.session).session).toBe(after.session)
  })
})
