// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appRow, FakeImage } from "./fixtures"

// A cold start draws the phone's bar from what it last was; the gateway's answers then take over (nav-cache.ts).

const gateway = vi.hoisted(() => ({
  answers: true,
  rows: [] as unknown[],
  navigation: undefined as unknown,
  calendar: true,
  memory: false,
  work: false,
  listStatus: 200,
  iconStatus: 200,
  icon: "",
  iconReads: 0,
}))
/** A read that never answers stands for the gateway not having answered yet. */
const read = <T,>(value: () => T) => (gateway.answers ? Promise.resolve(value()) : new Promise<T>(() => {}))

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>()
  const list = () =>
    read(() => gateway.listStatus).then((status) =>
      status === 200 ? read(() => gateway.rows) : Promise.reject(new actual.AppsApiError("refused", status)),
    )
  return { ...actual, appsApi: { list } }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getConfig: () => read(() => ({ config: { navigation: gateway.navigation }, revision: "1" })),
      getFeatures: () => read(() => ({ notesEnabled: false, calendarEnabled: gateway.calendar, workGrantsEnabled: gateway.work, memoryEnabled: gateway.memory })),
    },
  }
})
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authFetch: async () => {
    if (!gateway.answers) return new Promise<never>(() => {})
    gateway.iconReads += 1
    return { ok: gateway.iconStatus === 200, status: gateway.iconStatus, text: async () => gateway.icon }
  },
}))

import { MobileTabBar } from "@/components/chat/mobile-tab-bar"
import { clearNavCache, NAV_CACHE_KEY, navCache, rememberApps } from "@/lib/nav-cache"
import { clearAppIcons } from "../app-icon"
import { clearAppDirectory } from "../directory"

const svg = (colour: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle r="9" fill="${colour}"/></svg>`
const dataUrl = (source: string) => `data:image/svg+xml,${encodeURIComponent(source)}`
const MEAL = appRow("meal-prep", { name: "Meal prep", icon: { svg: true } })
const JOURNAL = appRow("journal", { name: "Journal", icon: { svg: false, name: "clock" } })

const tabs = () => screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"))
const picture = () => document.querySelector('[data-app-icon="meal-prep"]')?.getAttribute("src")

function open() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <MobileTabBar />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Ends the page: everything held in memory goes, as on an app restart. */
function quit() {
  cleanup()
  clearAppIcons()
  clearAppDirectory()
}

const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })

/** One run with the gateway answering, so there is something to start from next time. */
async function firstRun() {
  open()
  await waitFor(() => expect(picture()).toBe(dataUrl(svg("red"))))
  await waitFor(() => expect(tabs()).toEqual(["Meal prep", "Chat", "Journal", "Calendar", "More"]))
  await settled()
  quit()
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal("Image", FakeImage)
  Object.assign(gateway, {
    answers: true,
    rows: [MEAL, JOURNAL],
    navigation: { bottomBar: ["app:meal-prep", "chat", "app:journal", "calendar"] },
    calendar: true,
    memory: false,
    work: false,
    listStatus: 200,
    iconStatus: 200,
    icon: svg("red"),
    iconReads: 0,
  })
})

afterEach(() => {
  quit()
  vi.unstubAllGlobals()
})

describe("a cold start", () => {
  it("draws the whole bar, pictures included, on the first frame and before the gateway answers", async () => {
    await firstRun()
    gateway.answers = false

    open()

    expect(tabs()).toEqual(["Meal prep", "Chat", "Journal", "Calendar", "More"])
    expect(picture()).toBe(dataUrl(svg("red")))
  })

  it("draws the Work page's tab from the first frame, and takes it away once the gateway says it is off", async () => {
    Object.assign(gateway, { navigation: { bottomBar: ["chat", "work"] }, work: true, rows: [] })
    open()
    await waitFor(() => expect(tabs()).toEqual(["Chat", "Work", "More"]))
    await settled()
    quit()
    Object.assign(gateway, { answers: false })
    open()
    expect(tabs()).toEqual(["Chat", "Work", "More"])
    quit()

    Object.assign(gateway, { answers: true, work: false })
    open()
    await waitFor(() => expect(tabs()).toEqual(["Chat", "More"]))
  })

  it("keeps the same elements when the gateway says nothing changed", async () => {
    await firstRun()
    open()
    const before = screen.getAllByRole("link")
    const image = document.querySelector('[data-app-icon="meal-prep"]')

    await settled()
    await settled()

    expect(screen.getAllByRole("link")).toEqual(before)
    expect(document.querySelector('[data-app-icon="meal-prep"]')).toBe(image)
    expect(picture()).toBe(dataUrl(svg("red")))
  })

  it("then shows a reorder, a removal and a new picture", async () => {
    await firstRun()
    gateway.rows = [MEAL]
    gateway.navigation = { bottomBar: ["chat", "app:meal-prep"] }
    gateway.icon = svg("blue")

    open()

    await waitFor(() => expect(tabs()).toEqual(["Chat", "Meal prep", "More"]))
    await waitFor(() => expect(picture()).toBe(dataUrl(svg("blue"))))
    quit()
    gateway.answers = false
    open()
    expect(tabs()).toEqual(["Chat", "Meal prep", "More"])
    expect(picture()).toBe(dataUrl(svg("blue")))
  })

  it("shows an app added since", async () => {
    await firstRun()
    gateway.rows = [MEAL, JOURNAL, appRow("budget", { name: "Budget" })]
    gateway.navigation = { bottomBar: ["app:budget", "chat"] }

    open()

    await waitFor(() => expect(tabs()).toEqual(["Budget", "Chat", "More"]))
  })

  it("does not ask for the file of an app turned off since, and drops it", async () => {
    await firstRun()
    gateway.rows = [{ ...MEAL, enabled: false }, JOURNAL]
    gateway.iconReads = 0

    open()

    await waitFor(() => expect(tabs()).toEqual(["Chat", "Journal", "Calendar", "More"]))
    await settled()
    expect(gateway.iconReads).toBe(0)
    expect(navCache().icons).toEqual({})
  })

  it("drops the apps when the gateway says it has no apps API, and does not bring them back", async () => {
    await firstRun()
    gateway.listStatus = 404

    open()

    await waitFor(() => expect(tabs()).toEqual(["Chat", "Calendar", "More"]))
    expect(navCache().apps).toEqual([])
    expect(navCache().icons).toEqual({})
    quit()
    gateway.answers = false
    open()
    expect(tabs()).toEqual(["Chat", "Calendar", "More"])
  })

  it("keeps the apps when reading the list fails some other way", async () => {
    await firstRun()
    gateway.listStatus = 500

    open()
    await settled()

    expect(tabs()).toEqual(["Meal prep", "Chat", "Journal", "Calendar", "More"])
    expect(picture()).toBe(dataUrl(svg("red")))
  })

  it("keeps the picture when the gateway fails to serve it", async () => {
    await firstRun()
    gateway.iconStatus = 500

    open()
    await settled()

    expect(picture()).toBe(dataUrl(svg("red")))
    expect(navCache().icons?.["meal-prep"]?.url).toBe(dataUrl(svg("red")))
  })

  it("forgets a picture the gateway no longer has", async () => {
    await firstRun()
    gateway.iconStatus = 404

    open()

    await waitFor(() => expect(picture()).toBeUndefined())
    expect(navCache().icons).toEqual({})
  })
})

describe("the Memory item", () => {
  /** One run with memory on and the operator's bar naming it, then the page ends. */
  async function runWithMemory() {
    Object.assign(gateway, { memory: true, rows: [], navigation: { bottomBar: ["memory", "chat"] } })
    open()
    await waitFor(() => expect(tabs()).toEqual(["Memory", "Chat", "More"]))
    await settled()
    quit()
  }

  it("is there on the first frame when memory was on last time", async () => {
    await runWithMemory()
    gateway.answers = false

    open()

    expect(tabs()).toEqual(["Memory", "Chat", "More"])
  })

  it("goes once the gateway says memory is off, and stays gone", async () => {
    await runWithMemory()
    gateway.memory = false

    open()

    await waitFor(() => expect(tabs()).toEqual(["Chat", "More"]))
    quit()
    gateway.answers = false
    open()
    expect(tabs()).toEqual(["Chat", "More"])
  })

  it("is off in a copy kept before there was a switch for it", () => {
    localStorage.setItem(NAV_CACHE_KEY, JSON.stringify({ features: { notesEnabled: false, calendarEnabled: true } }))
    expect(navCache().features).toEqual({ notesEnabled: false, calendarEnabled: true, memoryEnabled: false, workGrantsEnabled: false })
  })

  // Sign-out and another person's sign-in both clear the copy (routes/auth-provider.tsx).
  it("is not kept for whoever uses the browser next", async () => {
    await runWithMemory()
    clearNavCache()
    gateway.answers = false

    open()

    expect(tabs()).not.toContain("Memory")
  })
})

describe("what is kept", () => {
  it("is only what an app is drawn from", () => {
    rememberApps([appRow("meal-prep", { error: "boom", build: "b1", webhooks: [{ name: "hook" }] })])
    const stored = localStorage.getItem(NAV_CACHE_KEY)!
    expect(stored).not.toContain("boom")
    expect(stored).not.toContain("b1")
    expect(stored).not.toContain("hook\"")
  })

  it.each([
    ["not JSON", "{"],
    ["not an object", "null"],
    ["the wrong shapes", '{"apps":[null,{"id":3}],"icons":{"a":{"url":"https://elsewhere.example/a.png","themed":false}}}'],
  ])("is ignored when it is %s", (_what, stored) => {
    localStorage.setItem(NAV_CACHE_KEY, stored)
    expect(navCache().apps ?? []).toEqual([])
    expect(navCache().icons ?? {}).toEqual({})
  })

  it("goes when it is cleared", async () => {
    await firstRun()
    clearNavCache()
    gateway.answers = false
    open()
    expect(tabs()).toEqual(["Chat", "Todos", "More"])
  })
})
