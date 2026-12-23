import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetFileReachability } from "@/lib/file-reachability"
import { CommentBody } from "@/routes/todos/task-page/comment-body"
import { formatMessage } from "../chat-messages"
import { inFileLinkSession } from "../file-link-session-context"
import { renderPathLink } from "../message-file-link"

const authFetch = vi.hoisted(() => vi.fn<(url: string) => Promise<Response>>())
const member = vi.hoisted(() => ({ value: false }))
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authFetch: (url: string) => authFetch(url),
  isMemberSession: () => member.value,
}))

/** What the gateway would say: which paths open, per session ("" for none). */
function gatewayOpens(files: Record<string, string[]>) {
  authFetch.mockImplementation(async (url) => {
    const { pathname, searchParams } = new URL(url, "http://gw")
    const session = /^\/api\/sessions\/([^/]+)\/files\/probe$/.exec(pathname)?.[1] ?? ""
    const reachable = Object.fromEntries(searchParams.getAll("path").map((path) => [path, !!files[session]?.includes(path)]))
    return Response.json({ reachable })
  })
}

/** Let the collected probe go out and its answer land. */
async function settle(ms = 50) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

function message(sessionId: string | undefined, text: string) {
  return <>{inFileLinkSession(sessionId, formatMessage(text))}</>
}

const links = () => screen.queryAllByRole("link").map((link) => link.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  resetFileReachability()
  authFetch.mockReset()
  member.value = false
})

afterEach(() => {
  vi.useRealTimers()
})

describe("a file path in a chat message", () => {
  it("links only once the gateway says it opens, and stays text when it does not", async () => {
    gatewayOpens({ local: ["design/real.md", "out/bare.txt"] })
    const { container } = render(message("local", "see `design/real.md`, `design/gone.md`, out/bare.txt and out/lost.txt"))

    // Nothing is linked before the answer.
    expect(links()).toEqual([])
    await settle()

    expect(links()).toEqual(["design/real.md", "out/bare.txt"])
    expect(screen.getByRole("link", { name: "design/real.md" }).getAttribute("href")).toBe("/file?path=design%2Freal.md&session=local")
    // A dead backticked path keeps reading as code; a bare one as prose.
    expect(screen.getByText("design/gone.md").tagName).toBe("CODE")
    expect(container.textContent).toContain("out/lost.txt")
  })

  it("is judged in its own session, so the same path can open for a remote agent and not a local one", async () => {
    gatewayOpens({ remote: ["/srv/work/out/log.txt"] })
    render(<>{message("local", "`/srv/work/out/log.txt`")}{message("remote", "`/srv/work/out/log.txt`")}</>)
    await settle()

    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/file?path=%2Fsrv%2Fwork%2Fout%2Flog.txt&session=remote"])
    expect(authFetch.mock.calls.map(([url]) => url.split("?")[0]).sort()).toEqual(["/api/sessions/local/files/probe", "/api/sessions/remote/files/probe"])
  })

  it("asks the instance about its own roots when there is no session", async () => {
    gatewayOpens({ "": ["knowledge/real.md"] })
    render(message(undefined, "`knowledge/real.md` `knowledge/gone.md` `/srv/work/x.md`"))
    await settle()

    expect(links()).toEqual(["knowledge/real.md"])
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual(["/api/files/probe?path=knowledge%2Freal.md&path=knowledge%2Fgone.md"])
  })

  it("asks once for many paths, repeats included, in requests the gateway will take", async () => {
    const paths = Array.from({ length: 120 }, (_, i) => `out/${i}.md`)
    gatewayOpens({ s: paths })
    render(<>{message("s", paths.map((path) => `\`${path}\``).join(" "))}{message("s", "`out/0.md` `out/1.md`")}</>)
    await settle()

    expect(authFetch.mock.calls.map(([url]) => new URL(url, "http://gw").searchParams.getAll("path").length)).toEqual([50, 50, 20])
    expect(links()).toHaveLength(122)
  })

  it("leaves web links as they are, asking nothing", async () => {
    render(message("s", "[docs](https://example.com/a/b.md) https://example.com/c/d.txt [mail](mailto:a@example.com)"))

    expect(links()).toEqual(["docs", "https://example.com/c/d.txt", "mail"])
    await settle()
    expect(authFetch).not.toHaveBeenCalled()
  })

  it("asks again about a missing file when it is named again, and links every mention once it exists", async () => {
    gatewayOpens({})
    const view = render(<div key="first">{message("s", "`out/report.md`")}</div>)
    await settle()
    expect(links()).toEqual([])

    gatewayOpens({ s: ["out/report.md"] })
    await settle(3_000)
    view.rerender(<><div key="first">{message("s", "`out/report.md`")}</div><div key="second">{message("s", "`out/report.md`")}</div></>)
    await settle()

    expect(links()).toEqual(["out/report.md", "out/report.md"])
    expect(authFetch).toHaveBeenCalledTimes(2)
  })

  it("links a file written after it was named, on the link already on screen", async () => {
    gatewayOpens({})
    render(message("s", "`out/report.md`"))
    await settle()
    expect(links()).toEqual([])

    gatewayOpens({ s: ["out/report.md"] })
    await settle(2_500)

    expect(links()).toEqual(["out/report.md"])
  })

  it("asks about a path that stays dead ever less often, and many in one request", async () => {
    gatewayOpens({})
    render(message("s", "`out/a.md` `out/b.md`"))
    await settle(60 * 60_000)

    // Doubling from two seconds to the five-minute ceiling: under twenty an hour, not eighteen hundred.
    expect(authFetch.mock.calls.length).toBeLessThan(20)
    expect(authFetch.mock.calls.every(([url]) => url.includes("out%2Fa.md") && url.includes("out%2Fb.md"))).toBe(true)
  })

  it("stops asking once the link has gone", async () => {
    gatewayOpens({})
    const view = render(message("s", "`out/a.md`"))
    await settle()
    view.unmount()
    await settle(10 * 60_000)

    expect(authFetch).toHaveBeenCalledTimes(1)
  })

  it("asks at once on returning to the page, and not while it is hidden", async () => {
    gatewayOpens({})
    render(message("s", "`out/a.md`"))
    await settle(10 * 60_000)
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    const asked = authFetch.mock.calls.length
    await settle(30 * 60_000)
    expect(authFetch.mock.calls.length).toBeLessThanOrEqual(asked + 1)
    expect(links()).toEqual([])

    gatewayOpens({ s: ["out/a.md"] })
    visibility.mockReturnValue("visible")
    act(() => { document.dispatchEvent(new Event("visibilitychange")) })
    await settle()

    expect(links()).toEqual(["out/a.md"])
    visibility.mockRestore()
  })

  it("keeps a working link through a failed re-check", async () => {
    gatewayOpens({ s: ["out/a.md"] })
    render(message("s", "`out/a.md`"))
    await settle()
    await settle(61_000)

    authFetch.mockResolvedValue(Response.json({ error: "could not reach the host" }, { status: 502 }))
    render(message("s", "`out/a.md`"))
    await settle()

    expect(links()).toEqual(["out/a.md", "out/a.md"])
  })

  it("links once a gateway that could not be asked answers", async () => {
    authFetch.mockRejectedValue(new Error("offline"))
    render(message("s", "`out/a.md`"))
    await settle()

    gatewayOpens({ s: ["out/a.md"] })
    await settle(10_000)

    expect(links()).toEqual(["out/a.md"])
  })

  it("is not linked when the gateway cannot be asked", async () => {
    authFetch.mockRejectedValue(new Error("offline"))
    render(message("s", "`out/a.md`"))
    await settle()
    expect(links()).toEqual([])

    authFetch.mockResolvedValue(Response.json({ error: "could not reach the host" }, { status: 502 }))
    render(message("s", "`out/b.md`"))
    await settle()
    expect(links()).toEqual([])
  })

  it("links as before against a gateway too old to have the probe", async () => {
    authFetch.mockResolvedValue(Response.json({ error: "Not found" }, { status: 404 }))
    render(message("s", "`out/a.md`"))
    await settle()
    expect(links()).toEqual(["out/a.md"])
  })

  it("is never linked for a member, who has no file reads", async () => {
    member.value = true
    render(message("s", "`out/a.md`"))
    await settle()
    expect(links()).toEqual([])
    expect(authFetch).not.toHaveBeenCalled()
  })
})

describe("an image path in a tool call's output", () => {
  it("links only when it opens", async () => {
    gatewayOpens({ s: ["/tmp/shots/real.png"] })
    render(<>{inFileLinkSession("s", [renderPathLink("/tmp/shots/real.png", 0), " ", renderPathLink("/tmp/shots/gone.png", 1)])}</>)
    await settle()
    expect(links()).toEqual(["/tmp/shots/real.png"])
  })
})

describe("a file link in a Todo comment", () => {
  function comment(body: string) {
    return <CommentBody body={body} byName={new Map()} isDark={false} expanded onToggle={() => {}} />
  }

  it("links a target that opens, keeps a dead one as its words, and leaves web links alone", async () => {
    gatewayOpens({ "": ["docs/real.md"] })
    render(comment("[the plan](docs/real.md), [a draft](docs/gone.md), [their copy](design/playable.md), [site](https://example.com/x.md), `docs/real.md`"))

    expect(links()).toEqual(["site"])
    await settle()

    expect(links()).toEqual(["the plan", "site"])
    expect(screen.getByRole("link", { name: "the plan" }).getAttribute("href")).toBe("/file?path=docs%2Freal.md")
    expect(screen.getByText(/a draft/).closest("a")).toBeNull()
  })
})
