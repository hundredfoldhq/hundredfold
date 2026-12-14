import { describe, expect, it } from "vitest"
import type { SessionTreeWire } from "../session-tree-api"
import { todoSessionCandidates } from "../session-tag-candidates"

describe("todoSessionCandidates", () => {
  it("offers the live roots of a tree that carries no detached list", () => {
    const root = { id: "s1", employee: "scout", title: "Build", status: "idle", children: [] }
    const tree = { roots: [root], directory: {}, totals: { nodes: 1, live: 0 } } as unknown as SessionTreeWire
    expect(todoSessionCandidates(tree, new Map()).map((candidate) => candidate.id)).toEqual(["s1"])
  })
})
