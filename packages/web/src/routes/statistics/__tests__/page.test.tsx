import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../usage-section", () => ({ UsageSection: () => <div data-testid="usage-section" /> }))

import StatisticsPage from "../page"

describe("the Statistics page", () => {
  it("is titled Statistics, as Limits is titled, and holds the charts", () => {
    render(<MemoryRouter><StatisticsPage /></MemoryRouter>)
    expect(screen.getByRole("heading", { name: "Statistics", level: 1 })).toBeTruthy()
    expect(screen.getByTestId("usage-section")).toBeTruthy()
  })

  it("links to Limits for the allowance", () => {
    render(<MemoryRouter><StatisticsPage /></MemoryRouter>)
    expect(screen.getByRole("link", { name: "Limits" }).getAttribute("href")).toBe("/limits")
  })
})
