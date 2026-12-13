import { afterEach, describe, expect, it, vi } from "vitest"
import { api } from "../api"
import { createBrowserGatewayTransport, installGatewayTransport } from "../gateway-transport"

let restoreTransport: (() => void) | null = null

afterEach(() => {
  restoreTransport?.()
  restoreTransport = null
})

describe("gateway URL consumers", () => {
  it("builds attachment addresses root-relative, so the transport (not the page) decides where they go", () => {
    restoreTransport = installGatewayTransport(createBrowserGatewayTransport({
      origin: "https://qa-a.example:7779",
      request: vi.fn(),
      navigate: vi.fn(),
    }))

    expect(api.workItemAttachmentUrl("TSK-12", "attachment 1")).toBe(
      "/api/work-items/TSK-12/attachments/attachment%201",
    )
  })
})
