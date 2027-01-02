import { NOTE_CLOSE } from "@hundredfold/gateway-events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { blocks, paragraph, StandIn, textIn } from "@/lib/notes-live/__tests__/stand-in"
import { NoteSession } from "../human/session"
import { holdNote, onceNoWordsHeld } from "../human/sessions"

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

  it("offers what is left once some of it is in the note after all, and nothing once all of it is", () => {
    const { gateway, session, dismiss } = open()
    gateway.notice({ type: "unplaced", items: [{ id: "1", block: "a", text: "T" }, { id: "2", block: "a", text: "w" }, { id: "3", block: "b", text: "Pegs" }] })
    gateway.notice({ type: "placed", items: [{ id: "1", text: "" }, { id: "3", text: "gs" }, { id: "9", text: "" }] })
    gateway.run()
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["w", "gs"])

    session.dismiss(session.snapshot.offers[0]!.key)
    expect(dismiss.mock.calls).toEqual([["n1", "2"]])
    gateway.notice({ type: "placed", items: [{ id: "3", text: "" }] })
    gateway.run()
    expect(session.snapshot.offers).toEqual([])
    session.close()
  })

  it("takes the gateway's list on connecting again for the whole of what it holds, and keeps its own offers", async () => {
    const { gateway, session, type } = open()
    gateway.refuses = { type: "refused", why: "large" }
    type("x")
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    gateway.run()
    gateway.notice({ type: "unplaced", items: [{ id: "1", block: "a", text: "gone" }, { id: "2", block: "b", text: "Pegs" }] })
    gateway.run()
    const kept = session.snapshot.offers.at(-1)!.key
    // Dismissed elsewhere, and placed, while this page was away.
    gateway.unplaced.push({ id: "2", block: "b", text: "Peg" })
    gateway.drop()
    await vi.advanceTimersByTimeAsync(1000)
    gateway.run()
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["x", "Peg"])
    expect(session.snapshot.offers.at(-1)!.key).toBe(kept)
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

describe("a note that could not be opened", () => {
  /** Every connection from here on is closed with `code` as soon as it opens. */
  async function closing(gateway: StandIn, code: number, ms: number): Promise<number[]> {
    const at: number[] = []
    let seen = gateway.connections.length
    for (let passed = 0; passed < ms; passed += 1000) {
      await vi.advanceTimersByTimeAsync(1000)
      if (gateway.connections.length === seen) continue
      seen = gateway.connections.length
      at.push(passed + 1000)
      gateway.end(code)
      gateway.run()
    }
    return at
  }
  const closed = async (gateway: StandIn) => {
    gateway.end(NOTE_CLOSE.closed)
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
  }

  it.each([["is closed", NOTE_CLOSE.closed], ["is worn", NOTE_CLOSE.worn], ["is spent", NOTE_CLOSE.spent], ["goes with the network", undefined]])(
    "offers the words that came with the hello, where it %s before the gateway's step 1", (_, code) => {
      const gateway = new StandIn()
      gateway.unplaced.push({ id: "1", block: "a", text: "Pegs" })
      // The hello and the words arrive, and the connection ends where the gateway's step 1 would have followed.
      const openSocket = (url: string) => {
        const socket = gateway.open(url)
        gateway.connection.toPage.splice(2)
        if (code) gateway.end(code)
        return socket
      }
      const session = new NoteSession("n1", { openSocket, url: () => "ws://note", dismiss: async () => {} })
      gateway.run()
      if (!code) gateway.drop()
      expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["Pegs"])
      session.close()
    })

  it("is tried again after longer each time, up to a minute", async () => {
    const { gateway, session } = open()
    await closed(gateway)
    const at = await closing(gateway, NOTE_CLOSE.closed, 240_000)
    expect(at.map((when, i) => when - (at[i - 1] ?? 0))).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000])
    session.close()
  })

  it("is not tried once no screen shows it, and is when one does again", async () => {
    const { gateway, session, type } = open()
    const first = holdNote("n3", () => session)
    gateway.commits = false
    type("q")
    gateway.connection.toGateway.length = 0
    await closed(gateway)
    first.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(await closing(gateway, NOTE_CLOSE.closed, 120_000)).toEqual([])
    const again = holdNote("n3", () => { throw new Error("made a second time") })
    gateway.run()
    expect(again.session.snapshot.link.status).toBe("live")
    again.session.dismiss(again.session.snapshot.offers[0]!.key)
    again.release()
    await vi.advanceTimersByTimeAsync(0)
  })

  it("is tried again if it is closed only after a screen has come back to it", async () => {
    const { gateway, session, type } = open()
    const first = holdNote("n4", () => session)
    gateway.commits = false
    type("q")
    first.release()
    await vi.advanceTimersByTimeAsync(0)
    const again = holdNote("n4", () => { throw new Error("made a second time") })
    await closed(gateway)
    expect(await closing(gateway, NOTE_CLOSE.closed, 20_000)).not.toEqual([])
    // Nothing of it is left held for the tests after this one.
    for (const offer of again.session.snapshot.offers) again.session.dismiss(offer.key)
    again.release()
    await vi.advanceTimersByTimeAsync(0)
    session.close()
  })

  it("is not tried again once it may not be read", async () => {
    const { gateway, session } = open()
    await closed(gateway)
    const at = await closing(gateway, NOTE_CLOSE.denied, 200_000)
    expect(at).toHaveLength(1)
    session.close()
  })
})

describe("the notes held", () => {
  it("is not said to hold no words while those of a note that is lost are on their way back", async () => {
    const { gateway, session, type } = open()
    const held = holdNote("n9", () => session)
    gateway.drop()
    type("x")
    const then = vi.fn()
    onceNoWordsHeld("n9", then)
    // It connects again and is refused before the word is taken: the connection says it is over, then hands the word back.
    await vi.advanceTimersByTimeAsync(1000)
    gateway.end(NOTE_CLOSE.denied)
    gateway.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(session.snapshot.offers.map((offer) => offer.words)).toEqual(["x"])
    expect(then).not.toHaveBeenCalled()
    session.dismiss(session.snapshot.offers[0]!.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(then).toHaveBeenCalledTimes(1)
    held.release()
  })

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
