import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ContribBoundary } from "../boundary"

const logged: string[] = []

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (typeof args[0] === "string") logged.push(args[0])
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  logged.length = 0
})

describe("ContribBoundary", () => {
  it("contains a tree that throws while rendering, names the failure, and leaves its neighbour", () => {
    function Broken(): never {
      throw new Error("the element tree gave up")
    }

    render(
      <>
        <ContribBoundary id="broken-tree"><Broken /></ContribBoundary>
        <ContribBoundary id="neighbour"><span>unaffected</span></ContribBoundary>
      </>,
    )

    expect(screen.getByText("unaffected")).toBeTruthy()
    expect(screen.getByText("broken-tree failed to render")).toBeTruthy()
    expect(screen.getByText("the element tree gave up")).toBeTruthy()
    expect(logged).toContain("[contrib:broken-tree]")
  })

  it("mounts the children again on Retry, so one that has stopped throwing recovers", () => {
    let broken = true
    function Flaky() {
      if (broken) throw new Error("not yet")
      return <span>recovered</span>
    }
    render(<ContribBoundary id="flaky"><Flaky /></ContribBoundary>)

    broken = false
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))

    expect(screen.getByText("recovered")).toBeTruthy()
  })
})

describe("colour in the boundary and the status bar", () => {
  // Colour cannot be resolved at runtime in jsdom (no stylesheet is applied), so the only place this invariant is
  // visible is the source.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const files: [string, string][] = [
    ["contrib/boundary.tsx", path.join(here, "..", "boundary.tsx")],
    ["components/status-bar.tsx", path.join(here, "..", "..", "components", "status-bar.tsx")],
  ]

  const HEX = /#[0-9a-fA-F]{3,8}\b/
  const FUNCTIONAL = /\b(?:rgba?|hsla?|oklch|color-mix)\(/
  const PALETTE =
    /\b(?:bg|text|border|fill|stroke|ring|shadow|from|via|to|decoration|outline|caret|accent)-(?:white|black|slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/

  it.each(files)("%s resolves every colour through a token", (_name, file) => {
    const source = readFileSync(file, "utf8")
    expect(HEX.exec(source)).toBeNull()
    expect(FUNCTIONAL.exec(source)).toBeNull()
    expect(PALETTE.exec(source)).toBeNull()
  })
})
