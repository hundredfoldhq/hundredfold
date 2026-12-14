import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { DocView } from "../doc-view"

/* A picture opened as a view tab keeps the lightbox's "open in a browser tab": a link to the file's own address, shown
 * inline, where a browser has a tab to give it. The native shell and an installed app have none, and a Todo
 * attachment's address answers only with the app's credentials, so those have no link. */

vi.mock("@/lib/gateway-file-probe", () => ({ probeGatewayFile: () => new Promise(() => {}) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

beforeAll(async () => {
  await import("@/components/gateway-file-view")
})

afterEach(() => {
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
  vi.unstubAllGlobals()
})

const view = (url: string, name: string) => ({ kind: "view" as const, view: { url, name } })

describe("a view tab's browser-tab link", () => {
  it("opens a published file's address inline in a new browser tab", async () => {
    render(<DocView doc={view("/api/files/shot-a", "shot-a.png")} />)
    const link = await screen.findByTestId("gateway-file-browser-tab") as HTMLAnchorElement
    expect(link.getAttribute("href")).toBe("/api/files/shot-a?inline=1")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toContain("noopener")
    expect(link.getAttribute("aria-label")).toBe("Open shot-a.png in a browser tab")
  })

  it("is not offered for a Todo attachment, whose address has no browser tab to give", async () => {
    render(<DocView doc={view("/api/work-items/TSK-1/attachments/wia_1", "mock-up.png")} />)
    await screen.findByTestId("gateway-file-view")
    expect(screen.queryByTestId("gateway-file-browser-tab")).toBeNull()
  })

  it("is not offered in the native shell", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    render(<DocView doc={view("/api/files/shot-a", "shot-a.png")} />)
    await screen.findByTestId("gateway-file-view")
    expect(screen.queryByTestId("gateway-file-browser-tab")).toBeNull()
  })

  it("is not offered in an installed app, which has no browser tab either", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("standalone"), addEventListener() {}, removeEventListener() {} }))
    render(<DocView doc={view("/api/files/shot-a", "shot-a.png")} />)
    await screen.findByTestId("gateway-file-view")
    expect(screen.queryByTestId("gateway-file-browser-tab")).toBeNull()
  })
})
