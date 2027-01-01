import { describe, expect, it } from "vitest"
import type { Audience } from "../api"
import { everyReader, readersLine } from "../readers"

const OWN: Audience = { owner: { name: "Kit", you: true }, people: [], agents: "edit" }
const line = (audience: Partial<Audience>, note: { mayEdit?: boolean; locked?: boolean } = {}) =>
  readersLine({ ...OWN, ...audience }, { mayEdit: true, locked: false, ...note })
const ana = { name: "Ana", role: "edit" as const }
const ben = { name: "Ben", role: "edit" as const }

describe("the line under a note's title, row by row (screens.md, \"A human note\")", () => {
  it("the operator's note, as made", () => {
    expect(line({})).toBe("Only you and the company’s agents can read and edit this")
  })

  it("a locked note", () => {
    expect(line({ agents: "read" }, { locked: true })).toBe("Only you can edit this. The company’s agents can read it")
    expect(line({ agents: "theirs" }, { locked: true })).toBe("Only you can edit this. Agents working for you can read it")
    expect(line({ agents: "theirs", people: [{ ...ana, role: "read" }] }, { locked: true }))
      .toBe("Only you can edit this. Ana can read it. Agents working for either of you can read it")
    expect(line({ agents: "theirs", people: [ana, { ...ben, role: "read" }] }, { locked: true }))
      .toBe("Only you and Ana can edit this. Ben can read it. Agents working for any of you can read it")
  })

  it("closed to the company's agents, or a board member's own", () => {
    expect(line({ agents: "theirs" })).toBe("Only you and agents working for you can read and edit this")
  })

  it("opened to a closed department, named or counted", () => {
    expect(line({ departments: { count: 1, names: ["research"] } }))
      .toBe("Only you, the company’s agents and the research department’s agents can read and edit this")
    expect(line({ departments: { count: 1 } })).toBe("Only you, the company’s agents and another department’s agents can read and edit this")
    expect(line({ agents: "read", departments: { count: 2 } }, { locked: true }))
      .toBe("Only you can edit this. The company’s agents and 2 other departments’ agents can read it")
  })

  it("shared: by name up to two and then a number, and who can only read apart", () => {
    expect(line({ people: [ana] })).toBe("Only you, Ana and the company’s agents can read and edit this")
    expect(line({ people: [ana, ben] })).toBe("Only you, Ana, Ben and the company’s agents can read and edit this")
    expect(line({ people: [ana, ben, { name: "Cy", role: "edit" }, { name: "Di", role: "edit" }] }))
      .toBe("Only you, Ana, Ben, 2 others and the company’s agents can read and edit this")
    expect(line({ people: [{ ...ana, role: "read" }] })).toBe("You and the company’s agents can read and edit this. Ana can read it")
    expect(line({ agents: "theirs", people: [ana] })).toBe("Only you, Ana and agents working for either of you can read and edit this")
    expect(line({ agents: "theirs", people: [{ ...ana, role: "read" }] }))
      .toBe("You and agents working for you can read and edit this. Ana can read it, and so can agents working for Ana")
    expect(line({ agents: "read", people: [ana, { ...ben, role: "read" }] }, { locked: true }))
      .toBe("Only you and Ana can edit this. Ben can read it. The company’s agents can read it")
  })

  it("the operator's, before their account is confirmed", () => {
    expect(line({ operators: ["Eve"] })).toBe("Only you, Eve and the company’s agents can read and edit this")
  })

  it("before that confirmation, to a reader who is none of the owners, names each once", () => {
    expect(line({ owner: { name: "Olive" }, operators: ["Eve"], people: [{ name: "Kit", role: "read", you: true }] }, { mayEdit: false }))
      .toBe("Olive and Eve can read and edit this. You can read it. The company’s agents can read and edit it")
  })

  it("somebody else's, shared with the reader", () => {
    const shared = { owner: { name: "Mo" }, people: [{ name: "Kit", role: "edit" as const, you: true as const }] }
    expect(line(shared)).toBe("Mo’s note. You can read and edit it. The company’s agents can read and edit it")
    expect(line({ ...shared, agents: "read" }, { mayEdit: false, locked: true }))
      .toBe("Mo’s note. You can read it. The company’s agents can read it")
    expect(line({ ...shared, agents: "theirs" })).toBe("Mo’s note. You can read and edit it. Agents working for you can too")
    expect(line({ ...shared, agents: "theirs" }, { mayEdit: false })).toBe("Mo’s note. You can read it. Agents working for you can read it")
    expect(line({ ...shared, owner: null }, { mayEdit: false })).toBe("A note shared with you. You can read it. The company’s agents can read and edit it")
  })

  it("pressed, lists everybody and what each may do", () => {
    expect(everyReader({ ...OWN, people: [{ ...ana, role: "read" }], departments: { count: 1, names: ["research"] } }, false)).toEqual([
      { who: "You", may: "Can read and edit" },
      { who: "Ana", may: "Can read" },
      { who: "The company’s agents", may: "Can read and edit" },
      { who: "The research department’s agents", may: "Can read and edit" },
    ])
    expect(everyReader({ ...OWN, agents: "theirs" }, true).at(-1)).toEqual({ who: "Agents working for one of these people", may: "Can read" })
  })
})
