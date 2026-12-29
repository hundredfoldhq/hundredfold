import { describe, expect, it } from "vitest"
import { fuzzyMatch } from "../fuzzy"

const score = (query: string, text: string) => fuzzyMatch(query, text)?.score ?? Number.NEGATIVE_INFINITY

describe("fuzzyMatch", () => {
  it("needs the query's characters in order, and nothing else", () => {
    expect(fuzzyMatch("nc", "New Chat")).not.toBeNull()
    expect(fuzzyMatch("cn", "New Chat")).toBeNull()
    expect(fuzzyMatch("xyz", "New Chat")).toBeNull()
    expect(fuzzyMatch("newer", "New Chat")).toBeNull()
  })

  it("ignores case, and reports where it matched", () => {
    expect(fuzzyMatch("NEW", "New Chat")?.positions).toEqual([0, 1, 2])
    expect(fuzzyMatch("nc", "New Chat")?.positions).toEqual([0, 4])
  })

  it("matches everything for an empty query, marking nothing", () => {
    expect(fuzzyMatch("", "New Chat")).toEqual({ score: 0, positions: [] })
    expect(fuzzyMatch("   ", "New Chat")).toEqual({ score: 0, positions: [] })
  })

  it("ranks characters that run together above characters scattered", () => {
    expect(score("abc", "xxabcxx")).toBeGreaterThan(score("abc", "xaxbxcx"))
  })

  it("ranks a word start above the middle of a word", () => {
    // "tab": the start of "Tabs", against the middle of "Stable".
    expect(score("tab", "Close Tabs")).toBeGreaterThan(score("tab", "Close Stable"))
  })

  it("ranks initials that land on word starts above a loose subsequence", () => {
    expect(score("nc", "New Chat")).toBeGreaterThan(score("nc", "Announce"))
  })

  it("ranks a prefix above the same letters later in the text", () => {
    expect(score("tod", "Todo: New")).toBeGreaterThan(score("tod", "Open Todos"))
  })

  it("prefers the shorter text when two match the same way", () => {
    expect(score("new", "New")).toBeGreaterThan(score("new", "New Chat"))
  })

  it("takes the better of two ways to place the letters, not the first", () => {
    // "ab" could use the first a (far from any b) or the later "ab" pair.
    const match = fuzzyMatch("ab", "xa xx ab")
    expect(match?.positions).toEqual([6, 7])
  })

  it("treats whitespace as a boundary between words that each have to match", () => {
    expect(fuzzyMatch("new chat", "Chat: New Chat")).not.toBeNull()
    expect(fuzzyMatch("chat new", "Chat: New Chat")).not.toBeNull()
    expect(fuzzyMatch("new todo", "Chat: New Chat")).toBeNull()
    expect(fuzzyMatch("todo new", "Todo: New…")?.positions).toEqual([0, 1, 2, 3, 6, 7, 8])
  })

  it("marks the category and the title of a typed 'category: title'", () => {
    const match = fuzzyMatch("todo: assign", "Todo: Assign…")
    expect(match).not.toBeNull()
  })

  it("stays quick on long text", () => {
    const text = "x".repeat(400) + " Open Settings"
    const started = performance.now()
    fuzzyMatch("opensett", text)
    expect(performance.now() - started).toBeLessThan(200)
  })
})
