/** What of a table counts against one save (`agent-limits.ts`): what the note is made to hold, not what is written. */
import { describe, expect, it } from "vitest"
import { addsTooMuch, isLong } from "../agent-limits.js"

const row = (cells: number, word = "c"): string => `|${` ${word} |`.repeat(cells)}`
const table = (columns: number, ...rows: string[]): string => [row(columns, "h"), row(columns, "---"), ...rows].join("\n")
const many = (count: number, line: string): string[] => Array.from({ length: count }, () => line)

describe("what a table counts for", () => {
  it("is its rows times its widest row, however short the others are written", () => {
    expect(addsTooMuch(table(100, ...many(60, "|c|")))).toBe(true)
    // One long row among short ones widens them all.
    expect(addsTooMuch(table(1, ...many(60, "|c|"), row(100)))).toBe(true)
    expect(addsTooMuch(table(2, ...many(60, "|c|")))).toBe(false)
  })

  it("includes the lines with no pipe that go on with it, up to the next block", () => {
    expect(addsTooMuch(table(100, ...many(60, "more")))).toBe(true)
    expect(addsTooMuch(`${table(100)}\n\n${many(60, "more").join("\n")}`)).toBe(false)
    expect(addsTooMuch(`${table(100)}\n- ${many(60, "more").join("\n- ")}`)).toBe(false)
  })

  it("counts the rows it already had where the save widens it", () => {
    const had = table(2, ...many(300, "|c|"))
    expect(addsTooMuch(had.replace(/^.*\n.*/, `${row(24, "h")}\n${row(24, "---")}`), had)).toBe(true)
    expect(addsTooMuch(`${had}\n| one | more |`, had)).toBe(false)
  })

  it("does not take an escaped pipe for a divider, and does take one after an escaped backslash", () => {
    expect(addsTooMuch(many(1900, "- a \\| b").join("\n"))).toBe(false)
    expect(addsTooMuch(many(1900, "- a \\\\| b").join("\n"))).toBe(true)
  })

  it("is told apart from other lines in time that grows with the line", () => {
    const space = " ".repeat(90_000)
    const from = performance.now()
    for (const line of [space, `${space}x`, `-${space}`, `|${space}-${space}x`]) {
      addsTooMuch(`a\n${line}`)
      isLong(`a\n${line}`)
    }
    expect(performance.now() - from).toBeLessThan(2000)
  })

  it("makes a note long by its cells", () => {
    expect(isLong(table(20, ...many(300, "|c|")))).toBe(true)
    expect(isLong(table(2, ...many(300, "|c|")))).toBe(false)
  })
})
