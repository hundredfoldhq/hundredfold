import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({
  api: { getLogs: vi.fn(async () => ({ lines: ["2026-01-01 10:00:00 [ERROR] the job failed", "2026-01-01 10:00:01 [INFO] the job ran", "2026-12-14T06:33:10.000Z [INFO] the gateway's own line"] })) },
}))

import { LiveStreamWidget } from "../live-stream-widget"

describe("the live log panel", () => {
  it("says it is live and names each line's level in words, not by colour alone", async () => {
    render(<LiveStreamWidget />)
    act(() => { window.dispatchEvent(new Event("open-live-stream")) })

    expect(await screen.findByRole("img", { name: "Live" })).toBeTruthy()
    expect(await screen.findByTitle("Error")).toBeTruthy()
    expect(screen.getAllByTitle("Info").length).toBeGreaterThan(0)
  })

  describe("in a browser west of UTC", () => {
    const zone = process.env.TZ
    beforeEach(() => { process.env.TZ = "America/New_York" })
    afterEach(() => { process.env.TZ = zone })

    it("shows the gateway's UTC lines at the reader's own time, and a zoneless line as written", async () => {
      render(<LiveStreamWidget />)
      act(() => { window.dispatchEvent(new Event("open-live-stream")) })

      expect(await screen.findByText("01:33:10")).toBeTruthy()
      expect(screen.getByText("10:00:00")).toBeTruthy()
    })
  })
})
