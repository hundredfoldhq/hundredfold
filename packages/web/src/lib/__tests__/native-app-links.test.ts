import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HundredfoldNativeBridge, NativeLinks } from "@/platform/native-bridge"
import { decideAppLink } from "../native-app-links"
import { bridgeFixture, deferred, response } from "./native-gateway-fixtures"

const restartPage = vi.hoisted(() => vi.fn())
vi.mock("../restart-page", () => ({ restartPage }))

const ALPHA = { id: "alpha", origin: "https://alpha.example" }
const BETA = { id: "beta", origin: "https://beta.example:7443" }
const PAIRED = { profiles: [ALPHA, BETA], activeId: ALPHA.id }
const scheme = (address: string) => `hundredfold://open?url=${encodeURIComponent(address)}`

describe("what a link does", () => {
  it.each(["/chat/abc", "/todos/ABC-1", "/apps/notes/day/today?x=1#top"])(
    "goes to %s on the gateway in use, both ways in",
    (path) => {
      const address = `https://alpha.example${path}`
      expect(decideAppLink(address, PAIRED)).toEqual({ kind: "navigate", path })
      expect(decideAppLink(scheme(address), PAIRED)).toEqual({ kind: "navigate", path })
    },
  )

  it("switches for a page of another paired gateway, matched on its exact origin", () => {
    expect(decideAppLink("https://beta.example:7443/chat/abc", PAIRED)).toEqual({ kind: "switch", profileId: "beta", path: "/chat/abc" })
    expect(decideAppLink(scheme("https://beta.example:7443/chat/abc"), PAIRED)).toEqual({ kind: "switch", profileId: "beta", path: "/chat/abc" })
    // The same host on another port is another gateway.
    expect(decideAppLink("https://beta.example/chat/abc", PAIRED).kind).toBe("browser")
  })

  it("opens an https link in the browser when the gateway is not paired or the page not linkable", () => {
    expect(decideAppLink("https://other.example/chat/abc", PAIRED)).toEqual({ kind: "browser", address: "https://other.example/chat/abc" })
    expect(decideAppLink("https://alpha.example/settings", PAIRED)).toEqual({ kind: "browser", address: "https://alpha.example/settings" })
    expect(decideAppLink("https://alpha.example/chat/abc", { profiles: [] })).toEqual({ kind: "browser", address: "https://alpha.example/chat/abc" })
  })

  it("says the app is not paired for an offered link to another gateway", () => {
    expect(decideAppLink(scheme("https://other.example:8443/todos/ABC-1"), PAIRED)).toEqual({ kind: "unpaired", host: "other.example:8443" })
  })

  it("takes a route only when the app has it", () => {
    expect(decideAppLink("hundredfold://org", PAIRED)).toEqual({ kind: "navigate", path: "/org" })
    expect(decideAppLink("hundredfold://logs?level=error", PAIRED)).toEqual({ kind: "navigate", path: "/logs?level=error" })
    expect(decideAppLink("hundredfold://todos/ABC-1", { profiles: [] })).toEqual({ kind: "navigate", path: "/todos/ABC-1" })
    expect(decideAppLink("hundredfold://nowhere", PAIRED)).toEqual({ kind: "ignore" })
  })

  it.each([
    "javascript:alert(1)",
    "http://alpha.example/chat/abc",
    scheme("javascript:alert(1)"),
    scheme("http://alpha.example/chat/abc"),
    scheme("https://someone:secret@alpha.example/chat/abc"),
    scheme("https://alpha.example/settings"),
    "https://someone@alpha.example/chat/abc",
    "hundredfold://",
    "not a link",
  ])("does nothing with %s", (raw) => {
    expect(decideAppLink(raw, PAIRED)).toEqual({ kind: "ignore" })
  })

  it.each(["/chat/a%2Fb", "/chat/a%5Cb", "/chat/a%2eb", "/chat/%zz"])("never opens the disguised path %s in the app", (path) => {
    expect(decideAppLink(`https://alpha.example${path}`, PAIRED).kind).toBe("browser")
    expect(decideAppLink(scheme(`https://alpha.example${path}`), PAIRED)).toEqual({ kind: "ignore" })
  })
})

/** The shared fixture names its devices by port, which two https gateways do not differ in. */
function httpsBridge() {
  const fixture = bridgeFixture()
  vi.mocked(fixture.bridge.pair).mockImplementation(async ({ target }) => ({
    origin: new URL(target.origin).origin,
    device: { id: `device:${new URL(target.origin).hostname}`, name: "Hundredfold shell" },
  }))
  return fixture
}

/** A shell holding links: `send` is a link arriving while the page runs. */
function linksFixture(startup: string | null = null) {
  let slot = startup
  let waiting: (() => void) | undefined
  const links: NativeLinks = {
    take: vi.fn(async () => {
      const link = slot
      slot = null
      return link
    }),
    onWaiting: vi.fn(async (callback: () => void) => {
      waiting = callback
      return () => {}
    }),
    openInBrowser: vi.fn(async () => {}),
  }
  const send = async (link: string) => {
    slot = link
    waiting?.()
    await settle()
  }
  return { links, send, waiting: () => slot }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

async function load(bridge: HundredfoldNativeBridge) {
  ;(window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__ = bridge
  // A fresh page: the manager and the link target are the module's own.
  vi.resetModules()
  const [bootstrap, follower, notices] = await Promise.all([
    import("../native-gateway-bootstrap"),
    import("../native-app-links"),
    import("../notices"),
  ])
  const raised: string[] = []
  notices.registerNoticeSink((notice) => raised.push(notice.title))
  return { bootstrap, follower, raised }
}

/** The page with alpha and beta paired and alpha in use. */
async function pairedPage(startup: string | null = null) {
  const fixture = httpsBridge()
  const shell = linksFixture(startup)
  const bridge = Object.assign(fixture.bridge, { links: shell.links }) as HundredfoldNativeBridge
  // Paired by an earlier page, so this one starts with a gateway.
  const earlier = await load(bridge)
  const manager = earlier.bootstrap.nativeGatewayProfiles()!
  const alpha = await manager.pair("https://alpha.example", "code", { activate: true })
  const beta = await manager.pair("https://beta.example", "code")
  const page = await load(bridge)
  const profiles = page.bootstrap.nativeGatewayProfiles()!
  page.bootstrap.installSavedNativeGateway()
  const navigate = vi.fn()
  return { ...page, ...shell, fixture, profiles, navigate, alpha, beta }
}

describe("following links", () => {
  beforeEach(() => restartPage.mockReset())
  afterEach(() => {
    delete (window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__
    localStorage.clear()
  })

  it("does nothing on a shell without links", async () => {
    const { bridge } = bridgeFixture()
    const { follower } = await load(bridge)
    const navigate = vi.fn()
    await follower.followAppLinks(navigate)
    expect(navigate).not.toHaveBeenCalled()
  })

  it("replaces the address at startup and pushes one that arrives later", async () => {
    const page = await pairedPage("https://alpha.example/chat/first")
    await page.follower.followAppLinks(page.navigate)
    expect(page.navigate).toHaveBeenLastCalledWith("/chat/first", { replace: true })

    await page.send("https://alpha.example/todos/ABC-1")
    expect(page.navigate).toHaveBeenLastCalledWith("/todos/ABC-1", { replace: false })
    expect(restartPage).not.toHaveBeenCalled()
  })

  it("starts the page again on the linked page of another gateway", async () => {
    const page = await pairedPage("https://beta.example/chat/abc")
    await page.follower.followAppLinks(page.navigate)

    expect(page.profiles.snapshot().activeId).toBe(page.beta.id)
    expect(page.profiles.leavingPage()).toBe(true)
    expect(restartPage).toHaveBeenCalledExactlyOnceWith("/chat/abc")
    expect(page.navigate).not.toHaveBeenCalled()
  })

  it("leaves a link that arrives while the page starts again for the new page", async () => {
    const page = await pairedPage("https://beta.example/chat/abc")
    await page.follower.followAppLinks(page.navigate)

    await page.send("https://beta.example/chat/later")

    expect(page.waiting()).toBe("https://beta.example/chat/later")
    expect(restartPage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["the gateway switched to", "https://beta.example/chat/two"],
    ["the gateway the page was on", "https://alpha.example/chat/two"],
  ])("leaves the next link, for %s, in the shell while a switch that ends the page is made", async (_, second) => {
    const page = await pairedPage()
    await page.follower.followAppLinks(page.navigate)
    const held = holdSwitch(page)

    await page.send("https://beta.example/chat/one")
    await page.send(second)
    expect(page.waiting()).toBe(second)

    held.release()
    await settle()
    await settle()

    expect(restartPage).toHaveBeenCalledExactlyOnceWith("/chat/one")
    expect(page.navigate).not.toHaveBeenCalled()
    expect(page.profiles.snapshot().activeId).toBe(page.beta.id)
    expect(page.waiting()).toBe(second)

    // The page that starts takes it, so the last one wins.
    restartPage.mockReset()
    const next = await load(window.__HUNDREDFOLD_NATIVE__!)
    next.bootstrap.installSavedNativeGateway()
    const navigate = vi.fn()
    await next.follower.followAppLinks(navigate)

    expect(page.waiting()).toBeNull()
    if (second.includes("alpha")) expect(restartPage).toHaveBeenCalledExactlyOnceWith("/chat/two")
    else expect(navigate).toHaveBeenCalledExactlyOnceWith("/chat/two", { replace: true })
  })

  it("follows links that arrive together one after another, and the last wins", async () => {
    const page = await pairedPage()
    await page.follower.followAppLinks(page.navigate)
    // The shell may answer a later take first: only one is ever asked for at a time.
    const answers: ((link: string) => void)[] = []
    vi.mocked(page.links.take).mockImplementation(() => new Promise((resolve) => answers.push(resolve)))

    await page.send("unused")
    await page.send("unused")
    expect(answers).toHaveLength(1)
    answers[0]!("https://alpha.example/chat/one")
    await settle()
    answers[1]!("https://alpha.example/chat/two")
    await settle()

    expect(page.navigate.mock.calls.map(([path]) => path)).toEqual(["/chat/one", "/chat/two"])
  })

  it("drops the target when the person chooses another gateway before the switch is made", async () => {
    const page = await pairedPage()
    const gamma = await page.profiles.pair("https://gamma.example", "code")
    await page.follower.followAppLinks(page.navigate)
    const held = holdSwitch(page)

    await page.send("https://beta.example/chat/one")
    const chosen = page.profiles.select(gamma.id)
    held.release()
    await chosen
    await settle()

    expect(restartPage).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it("drops the target when the person was already switching to that gateway, and goes back", async () => {
    const page = await pairedPage()
    await page.follower.followAppLinks(page.navigate)
    const held = holdSwitch(page)

    const chosen = page.profiles.select(page.beta.id)
    await page.send("https://beta.example/chat/one")
    const back = page.profiles.select(page.alpha.id)
    held.release()
    await Promise.allSettled([chosen, back])
    await settle()
    expect(page.profiles.snapshot().activeId).toBe(page.alpha.id)
    expect(restartPage).not.toHaveBeenCalled()

    await page.profiles.select(page.beta.id)
    expect(restartPage).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it("starts on the link's page when the person was already switching to that gateway", async () => {
    const page = await pairedPage()
    await page.follower.followAppLinks(page.navigate)
    const held = holdSwitch(page)

    const chosen = page.profiles.select(page.beta.id)
    await page.send("https://beta.example/chat/one")
    held.release()
    await chosen
    await settle()

    expect(restartPage).toHaveBeenCalledExactlyOnceWith("/chat/one")
  })

  it("forgets the target of a switch that failed", async () => {
    const page = await pairedPage()
    await page.follower.followAppLinks(page.navigate)
    const { queryClient } = await import("../query-client")
    vi.spyOn(queryClient, "cancelQueries").mockRejectedValueOnce(new Error("no"))

    await page.send("https://beta.example/chat/abc")
    await settle()
    expect(page.profiles.snapshot().activeId).toBe(page.alpha.id)
    expect(restartPage).not.toHaveBeenCalled()

    await page.profiles.select(page.beta.id)
    expect(restartPage).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it("sends the router to the page while the gateway in use asks to be paired", async () => {
    const page = await pairedPage("https://alpha.example/chat/abc")
    page.fixture.requests.mockResolvedValue(response({ authRequired: true, authenticated: false }))

    await page.follower.followAppLinks(page.navigate)

    expect(page.navigate).toHaveBeenCalledExactlyOnceWith("/chat/abc", { replace: true })
  })

  it("switches in place when the page has no gateway of its own yet", async () => {
    const page = await pairedPage()
    // The record of which gateway was in use is gone; both are still paired.
    const { loadNativeGatewayProfiles, persistNativeGatewayProfiles } = await import("../native-gateway-profile-storage")
    const stored = loadNativeGatewayProfiles(localStorage)
    persistNativeGatewayProfiles(localStorage, { revision: stored.revision + 1, activeId: undefined, profiles: stored.profiles })
    const bridge = window.__HUNDREDFOLD_NATIVE__!
    const shell = linksFixture("https://beta.example/chat/abc")
    const fresh = await load({ ...bridge, links: shell.links })
    const navigate = vi.fn()

    await fresh.follower.followAppLinks(navigate)
    await settle()

    expect(navigate).toHaveBeenCalledExactlyOnceWith("/chat/abc", { replace: true })
    expect(fresh.bootstrap.nativeGatewayProfiles()!.snapshot().activeId).toBe(page.beta.id)
    expect(restartPage).not.toHaveBeenCalled()
  })

  it("hands the browser what is not the app's to open, and says when nothing takes it", async () => {
    const page = await pairedPage("https://other.example/chat/abc")
    await page.follower.followAppLinks(page.navigate)
    expect(page.links.openInBrowser).toHaveBeenCalledExactlyOnceWith({ url: "https://other.example/chat/abc" })
    expect(page.raised).toEqual([])

    vi.mocked(page.links.openInBrowser).mockRejectedValueOnce({ code: "open-failed" })
    await page.send("https://other.example/chat/def")
    expect(page.raised).toEqual(["No browser could open the link"])
    expect(page.navigate).not.toHaveBeenCalled()
  })

  it("says which host the app is not paired with, and stays", async () => {
    const page = await pairedPage(scheme("https://other.example/chat/abc"))
    await page.follower.followAppLinks(page.navigate)

    expect(page.raised).toEqual(["This app is not paired with other.example"])
    expect(page.navigate).not.toHaveBeenCalled()
    expect(page.links.openInBrowser).not.toHaveBeenCalled()
    expect(page.profiles.snapshot().activeId).toBe(page.alpha.id)
  })
})

/** Holds the next switch before it takes effect, as a slow hand-over of the gateway being left does. */
function holdSwitch(page: { profiles: unknown }) {
  const gate = deferred<void>()
  const manager = page.profiles as { options: { beforeCommit?: (change: unknown) => void | Promise<void> } }
  const before = manager.options.beforeCommit
  manager.options.beforeCommit = async (change) => {
    await gate.promise
    await before?.(change)
  }
  return { release: () => gate.resolve() }
}
