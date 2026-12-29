// @vitest-environment-options {"url": "https://gateway.example.com/"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { createMemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const bridge = vi.hoisted(() => ({ current: undefined as object | undefined }))
vi.mock("@/platform/native-bridge", () => ({ nativeBridge: () => bridge.current }))

import { OPEN_IN_APP_DISMISSED_KEY, OpenInAppBar } from "../open-in-app-bar"

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36"

function browser(userAgent: string, maxTouchPoints = 5) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => maxTouchPoints })
}

const routerAt = (entry: string) => createMemoryRouter([{ path: "*", element: null }], { initialEntries: [entry] })
const offer = () => screen.queryByRole("link", { name: "Open" })
const linked = () => new URL(offer()!.getAttribute("href")!).searchParams.get("url")

beforeEach(() => {
  localStorage.clear()
  bridge.current = undefined
  browser(IPHONE)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("the Open in app bar", () => {
  it.each([["iPhone", IPHONE], ["iPadOS", IPAD], ["Android", ANDROID]])("offers the page to an %s browser", (_name, agent) => {
    browser(agent)
    render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
    expect(offer()!.getAttribute("href")!.startsWith("hundredfold://open?url=")).toBe(true)
    expect(linked()).toBe(`${window.location.origin}/todos/abc-1`)
  })

  it("offers nothing on a plain http gateway, whose links the app refuses", () => {
    vi.stubGlobal("location", new URL("http://192.168.1.10:8443/todos/abc-1"))
    render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
    expect(offer()).toBeNull()
  })

  it("never shows on a computer, a Mac without touch included", () => {
    for (const [agent, touch] of [[IPAD, 0], ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10], ["Mozilla/5.0 (X11; Linux x86_64)", 0]] as const) {
      browser(agent, touch)
      render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
      expect(offer()).toBeNull()
      cleanup()
    }
  })

  it("never shows in the app or in an installed web app", () => {
    bridge.current = {}
    render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
    expect(offer()).toBeNull()
    cleanup()
    bridge.current = undefined
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)" }))
    render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
    expect(offer()).toBeNull()
  })

  it("follows the router: a chat by its /chat/ form, and nothing for a page that cannot be linked", async () => {
    const router = routerAt("/settings")
    render(<OpenInAppBar router={router} />)
    expect(offer()).toBeNull()
    await act(() => router.navigate("/?session=s-42"))
    expect(linked()).toBe(`${window.location.origin}/chat/s-42`)
    await act(() => router.navigate("/apps/demo/board?tab=2"))
    expect(linked()).toBe(`${window.location.origin}/apps/demo/board?tab=2`)
    await act(() => router.navigate("/"))
    expect(offer()).toBeNull()
  })

  it("stays dismissed once dismissed", () => {
    render(<OpenInAppBar router={routerAt("/todos/abc-1")} />)
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(offer()).toBeNull()
    expect(localStorage.getItem(OPEN_IN_APP_DISMISSED_KEY)).toBe("1")
    cleanup()
    render(<OpenInAppBar router={routerAt("/todos/abc-2")} />)
    expect(offer()).toBeNull()
  })
})
