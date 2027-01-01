/** The checks of written lines that are kept: what tells two apart, that one is made once, and that they are bounded. */
import { fromMarkdown } from "mdast-util-from-markdown"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { writeInline } from "../write-inline.js"

vi.mock("mdast-util-from-markdown", async (original) => {
  const real = await original<typeof import("mdast-util-from-markdown")>()
  return { ...real, fromMarkdown: vi.fn(real.fromMarkdown) }
})

const reads = vi.mocked(fromMarkdown)
const bold = (words: string) => [{ insert: words, attributes: { bold: true as const } }]

describe("a check of a written line", () => {
  beforeEach(() => reads.mockClear())

  it("is made once for the same line", () => {
    writeInline(bold("kept once"))
    const first = reads.mock.calls.length
    writeInline(bold("kept once"))

    expect(first).toBeGreaterThan(0)
    expect(reads.mock.calls.length).toBe(first)
  })

  it("is not shared between a line that may break and one that may not", () => {
    const picture = [{ insert: "![ " }, { insert: "a](/files/p)" }]
    const apart = [writeInline(picture, { oneLine: true }), writeInline(picture)]

    expect(apart[0]).not.toBe(apart[1])
  })

  it("is let go of once much else has been checked", () => {
    writeInline(bold("the oldest"))
    // Well past what is kept, in lines long enough that a few of them fill it.
    for (let i = 0; i < 60; i++) writeInline(bold(`${i} ${"word ".repeat(10_000)}`))
    reads.mockClear()
    writeInline(bold("the oldest"))

    expect(reads).toHaveBeenCalled()
  }, 60_000)
})
