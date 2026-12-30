import { render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const features = vi.hoisted(() => ({ current: { data: undefined as { memoryEnabled?: boolean } | undefined, isPending: false } }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => features.current }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/routes/memory/page", () => ({ default: () => <div data-testid="memory-page" /> }))

import { MemoryFeatureRoute } from "../page-routes"

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

const open = () => render(<MemoryRouter initialEntries={["/memory"]}><MemoryFeatureRoute /><Where /></MemoryRouter>)

describe("the operator's Memory page", () => {
  beforeEach(() => { features.current = { data: undefined, isPending: false } })

  it("is there where memory is on", async () => {
    features.current.data = { memoryEnabled: true }
    open()
    expect(await screen.findByTestId("memory-page")).toBeTruthy()
    expect(screen.queryByText(/Memory is off/)).toBeNull()
  })

  it.each([{ memoryEnabled: false }, {}, undefined])("says memory is off, and stays where it is, on %j", async (data) => {
    features.current.data = data
    open()
    expect(await screen.findByText(/Memory is off/)).toBeTruthy()
    expect(screen.getByRole("link", { name: "See how to set it up" }).getAttribute("href")).toContain("/docs/memory.md#before-you-turn-it-on")
    expect(screen.queryByTestId("memory-page")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/memory")
  })

  it("says neither until it is known", () => {
    features.current.isPending = true
    open()
    expect(screen.queryByText(/Memory is off/)).toBeNull()
    expect(screen.queryByTestId("memory-page")).toBeNull()
  })
})
