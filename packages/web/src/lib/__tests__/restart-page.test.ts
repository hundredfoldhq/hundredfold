import { afterEach, describe, expect, it, vi } from "vitest"
import { restartPage } from "../restart-page"

describe("starting the page again", () => {
  const replace = vi.fn()
  const real = window.location

  function to(path?: string): string {
    Object.defineProperty(window, "location", { configurable: true, value: { replace, pathname: "/", search: "" } })
    replace.mockClear()
    restartPage(path)
    return replace.mock.calls[0]![0] as string
  }

  afterEach(() => Object.defineProperty(window, "location", { configurable: true, value: real }))

  it("goes to the root, or to a path of this app with its query and hash", () => {
    expect(to()).toBe("/")
    expect(to("/chat/abc?x=1#y")).toBe("/chat/abc?x=1#y")
    expect(to("/apps/notes/today")).toBe("/apps/notes/today")
  })

  it.each([
    ["/todos/abc", "", "/todos/abc#c9"],
    ["/apps/notes/day", "?x=1", "/apps/notes/day?x=1#top"],
  ])("loads again on %s%s when only a fragment is added, which going to the address would not do", (pathname, search, path) => {
    const reload = vi.fn()
    const address = vi.spyOn(window.history, "replaceState").mockImplementation(() => {})
    Object.defineProperty(window, "location", { configurable: true, value: { replace, reload, pathname, search } })
    replace.mockClear()

    restartPage(path)

    expect(address).toHaveBeenCalledExactlyOnceWith(null, "", path)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(replace).not.toHaveBeenCalled()
    address.mockRestore()
  })

  it.each(["https://other.example/chat/abc", "//other.example/chat/abc", "/\\other.example", "/\t/other.example", "chat/abc", "/nowhere", "javascript:alert(1)"])(
    "goes to the root instead of %j",
    (path) => expect(to(path)).toBe("/"),
  )
})
