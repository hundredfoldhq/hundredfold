import { describe, expect, it } from "vitest"
import {
  beforeNote, draftCount, draftedRows, draftOps, draftRemove, draftSetAside, endName, goAhead, heldBy, kindHint, stateNote, waitFor,
  type AfterOrderWire, type OrderDraft, type OrderEnd,
} from "../orders"

const todo = (id: string, title = id): OrderEnd => ({ type: "todo", id, title, status: "backlog" })
const repeat = (id: string, title: string): OrderEnd => ({ type: "series", id, title })
const saved = (patch: Partial<AfterOrderWire> = {}): AfterOrderWire => ({ id: "ord_1", kind: "after", state: "counts", earlier: repeat("ser_1", "Warm-up"), ...patch })

describe("the words of an order", () => {
  it("never names one the reader may not open", () => {
    expect(endName(null)).toBe("a Todo you can't open")
    expect(endName(todo("ACM-12", "Write"))).toBe("ACM-12 Write")
    expect(endName(repeat("ser_1", "Warm-up"))).toBe("Warm-up")
  })

  it("tells the two settings apart, by what the later one is", () => {
    expect(kindHint("after", "todo")).toContain("still goes ahead")
    expect(kindHint("must_after", "series")).toContain("this is skipped too")
    expect(kindHint("must_after", "todo")).toContain("you're asked what to do")
  })

  it("says of no closed one that it goes ahead", () => {
    const closed: OrderEnd = { type: "todo", id: "TSK-4", title: "Send", status: "cancelled" }
    expect(stateNote("cancelled")).toBe("Cancelled, so this goes ahead")
    expect(stateNote("cancelled", "nobody", true)).toBe("Cancelled")
    for (const state of ["done", "cancelled", "held", "not_planned"] as const) expect(beforeNote(state, closed)).toBeNull()
    // What is true of the order itself is still said.
    expect(beforeNote("set_aside", closed)).toBe("Set aside")
  })

  it("says nothing of one that counts, and why of one that does not", () => {
    expect(stateNote("counts")).toBeNull()
    expect(stateNote("loop")).toContain("loop")
    expect(beforeNote("cancelled")).toBe("It goes ahead")
    expect(beforeNote("set_aside")).toBe("Set aside")
    // "Done" alone would read as the later one being done.
    expect(beforeNote("done")).toBe("This is done, so it goes ahead")
    // Nobody is still to choose for a later one that is closed.
    expect(stateNote("held", "nobody")).toBe("Cancelled")
    // Who may not choose is not asked to.
    expect(stateNote("held", "another")).toBe("Cancelled: waiting for a choice")
    expect(beforeNote("held", { type: "todo", id: "TSK-4", title: "Send", status: "cancelled" })).toBeNull()
    expect(beforeNote("held", { type: "todo", id: "TSK-4", title: "Send", status: "backlog" })).toBe("It is waiting for a choice")
  })
})

describe("changes held until Save", () => {
  const rows = (drafts: OrderDraft[], from: AfterOrderWire[] = [saved()]) => draftedRows(from, drafts).map((row) => `${row.id} ${row.kind} ${row.state}`)

  it("sends each as the contract's operation", () => {
    expect(draftOps([
      { do: "set", kind: "must_after", end: repeat("ser_2", "Defrost") },
      { do: "replace", order: "link:ACM-1", end: todo("ACM-30") },
      { do: "set_aside", order: "ord_1" },
      { do: "remove", order: "ord_2" },
      { do: "count", order: "ord_3" },
    ])).toEqual([
      { do: "set", earlier: "ser_2", kind: "must_after" },
      { do: "replace", order: "link:ACM-1", earlier: "ACM-30" },
      { do: "set_aside", order: "ord_1" },
      { do: "remove", order: "ord_2" },
      { do: "count", order: "ord_3" },
    ])
  })

  it("shows an added one, and the other kind of one already there in its place", () => {
    expect(rows([{ do: "set", kind: "must_after", end: repeat("ser_2", "Defrost") }])).toEqual(["ord_1 after counts", "new:ser_2 must_after counts"])
    expect(rows([{ do: "set", kind: "must_after", end: repeat("ser_1", "Warm-up") }])).toEqual(["ord_1 must_after counts"])
  })

  it("forgets an added one that is removed, and removes a saved one with whatever was changed of it", () => {
    const added: OrderDraft = { do: "set", kind: "after", end: repeat("ser_2", "Defrost") }
    const [, row] = draftedRows([saved()], [added])
    expect(draftRemove([added], row)).toEqual([])
    const changed: OrderDraft[] = [{ do: "set_aside", order: "ord_1" }, { do: "set", kind: "must_after", end: repeat("ser_1", "Warm-up") }]
    expect(draftRemove(changed, draftedRows([saved()], changed)[0])).toEqual([{ do: "remove", order: "ord_1" }])
  })

  it("lets go of a set aside that was not saved, and counts a saved one again", () => {
    const [row] = draftedRows([saved()], [])
    const aside = draftSetAside([], row)
    expect(rows(aside)).toEqual(["ord_1 after set_aside"])
    expect(draftCount(aside, draftedRows([saved()], aside)[0])).toEqual([])
    const already = saved({ state: "set_aside" })
    expect(draftCount([], already)).toEqual([{ do: "count", order: "ord_1" }])
    expect(rows([{ do: "count", order: "ord_1" }], [already])).toEqual(["ord_1 after counts"])
  })
})

describe("a held one", () => {
  const link = saved({ id: "link:ACM-1", kind: "blocked_by", state: "held", earlier: todo("ACM-1") })
  const must = saved({ id: "ord_2", kind: "must_after", state: "held", earlier: todo("ACM-1") })

  it("goes ahead by setting every order that holds it aside", () => {
    expect(goAhead([link, must])).toEqual([{ do: "set_aside", order: "link:ACM-1" }, { do: "set_aside", order: "ord_2" }])
  })

  it("waits for another by replacing the first and setting the rest aside, and a link becomes Must come after", () => {
    const drafts = waitFor([link, must], todo("ACM-30"))
    expect(draftOps(drafts)).toEqual([{ do: "replace", order: "link:ACM-1", earlier: "ACM-30" }, { do: "set_aside", order: "ord_2" }])
    expect(draftedRows([link], drafts.slice(0, 1)).map((row) => `${row.kind} ${row.state} ${row.earlier?.id}`)).toEqual(["blocked_by set_aside ACM-1", "must_after counts ACM-30"])
  })

  it("is asked about for its own orders alone: a repeat's are chosen on the repeat", () => {
    expect(heldBy({ after: [link, { ...must, from: "series" }], before: [], held: true })).toEqual([link])
  })
})
