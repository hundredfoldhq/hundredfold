import { act, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({
  api: { getLogs: vi.fn(async () => ({ lines: ["2026-01-01 10:00:00 [ERROR] the job failed", "2026-01-01 10:00:01 [INFO] the job ran"] })) },
}))

import { LiveStreamWidget } from "../live-stream-widget"

describe("the live log panel", () => {
  it("says it is live and names each line's level in words, not by colour alone", async () => {
    render(<LiveStreamWidget />)
    act(() => { window.dispatchEvent(new Event("open-live-stream")) })

    expect(await screen.findByRole("img", { name: "Live" })).toBeTruthy()
    expect(await screen.findByTitle("Error")).toBeTruthy()
    expect(screen.getByTitle("Info")).toBeTruthy()
  })
})
