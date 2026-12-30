import { describe, expect, it } from "vitest"
import { isLinkablePath, linkablePage, openInAppHref, readAppLink } from "../app-link"

const HOST = "https://gateway.example.test"

describe("which pages a link may open", () => {
  it.each(["/chat/abc-123", "/todos/ABC-1", "/todos/b/team", "/apps/notes", "/apps/notes/a/b"])("%s", (path) => {
    expect(isLinkablePath(path)).toBe(true)
  })

  it.each([
    "/", "/chat", "/chat/", "/chat/a/b", "/apps", "/apps/", "/api/sessions", "/settings", "/invite", "/chatter/a",
    "/chat/%2e%2e", "/apps/x/%2Fetc", "/apps/x/a%5cb", "/chat/%E0%A4%A", "/apps//x", "/chat/a\\b",
  ])("not %s", (path) => {
    expect(isLinkablePath(path)).toBe(false)
  })
})

describe("the page a browser is on", () => {
  it("gives a chat its link form", () => {
    expect(linkablePage(`${HOST}/?session=abc-123`)).toBe(`${HOST}/chat/abc-123`)
  })
  it("keeps a page that is already a link, query and hash included", () => {
    expect(linkablePage(`${HOST}/apps/notes/a?x=1#b`)).toBe(`${HOST}/apps/notes/a?x=1#b`)
  })
  it.each(["/", "/settings", "/?session=", "/?session=..%2Fx"])("offers nothing on %s", (path) => {
    expect(linkablePage(`${HOST}${path}`)).toBeUndefined()
  })
})

describe("reading a link", () => {
  it("reads back what the page offers", () => {
    const address = `${HOST}/apps/notes/a?x=1&y=%26#b`
    expect(readAppLink(openInAppHref(address))).toEqual({
      kind: "page", via: "scheme", origin: HOST, path: "/apps/notes/a?x=1&y=%26#b", address,
    })
  })
  it("reads an address the phone handed over", () => {
    expect(readAppLink(`${HOST}:8443/todos/ABC-1`)).toEqual({
      kind: "page", via: "https", origin: `${HOST}:8443`, path: "/todos/ABC-1", address: `${HOST}:8443/todos/ABC-1`,
    })
  })
  it("sends an address that is not a linkable page elsewhere", () => {
    expect(readAppLink(`${HOST}/chat/%E0%A4%A`)).toEqual({ kind: "elsewhere", address: `${HOST}/chat/%E0%A4%A` })
  })
  it("keeps routes of the gateway in use", () => {
    expect(readAppLink("hundredfold://org")).toEqual({ kind: "route", path: "/org" })
    expect(readAppLink("hundredfold://todos/ABC-1?a=1")).toEqual({ kind: "route", path: "/todos/ABC-1?a=1" })
  })
  it.each([
    "", "nonsense", "hundredfold://", "hundredfold:org", "hundredfold://open", "hundredfold://open?url=", "hundredfold://open?url=nonsense",
    "hundredfold://open?url=http%3A%2F%2Fgateway.example.test%2Fchat%2Fa", "hundredfold://open?url=javascript%3Aalert(1)",
    `hundredfold://open?url=${encodeURIComponent(`${HOST}/settings`)}`,
    "hundredfold://org/%2e%2e/x", "https://user:pass@gateway.example.test/chat/a", "http://gateway.example.test/chat/a", "file:///etc/passwd",
  ])("refuses %s", (raw) => {
    expect(readAppLink(raw)).toBeUndefined()
  })
})
