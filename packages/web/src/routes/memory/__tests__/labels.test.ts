import { describe, expect, it } from "vitest"
import type { MemoryStoreWire } from "@/lib/memory-api"
import { archivedWords, shortDate, strengthWords, takesEntries, whoName } from "../labels"

const store = (extra: Partial<MemoryStoreWire>): MemoryStoreWire =>
  ({ id: "board:a", name: "A", kind: "board", private: false, entries: 0, archived: 0, role: "operator", closed: false, ...extra })

describe("the words", () => {
  it.each([[1, "Strong"], [0.5, "Strong"], [0.4999, "Fading"], [0.15, "Fading"], [0.1499, "Nearly archived"], [0, "Nearly archived"]])(
    "call a strength of %s %s",
    (strength, word) => expect(strengthWords(strength).word).toBe(word),
  )

  it("name a writer, or say what kind of one has no name", () => {
    expect(whoName({ kind: "employee", id: "ada", name: "Ada" })).toBe("Ada")
    expect(whoName({ kind: "session", id: null, name: "session" })).toBe("A session")
    expect(whoName({ kind: "import", id: null, name: "import" })).toBe("Imported")
    expect(whoName({ kind: "gateway", id: null, name: "gateway" })).toBe("Hundredfold")
  })

  it("say the year of a date only when it is not this one", () => {
    const now = new Date(2026, 11, 29)
    expect([shortDate("2026-12-09T12:00:00", now), shortDate("2025-12-09T12:00:00", now)]).toEqual(["9 Dec", "9 Dec 2025"])
    expect(archivedWords({ archivedAt: "2026-12-10T12:00:00", archivedReason: "faded" }, now)).toBe("Archived 10 Dec, faded, not used")
  })

  it("offer a new entry only to a store the viewer may write to whose department is not archived", () => {
    expect(takesEntries(store({ role: "collaborator" }))).toBe(true)
    expect(takesEntries(store({ role: "viewer" }))).toBe(false)
    expect(takesEntries(store({ closed: true }))).toBe(false)
  })
})
