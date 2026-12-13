import { afterEach, describe, expect, it } from "vitest"
import { gatewayFileRef, sameOriginPath, viewHref, viewQueryFile, browserHref, cleanFileName } from "../gateway-file"
import { dispositionName } from "../gateway-file-probe"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"
import { memberAttachmentPath } from "../member-source"

function transportAt(origin: string): GatewayTransport {
  return {
    profile: { id: `test:${origin}`, origin },
    httpUrl: (path) => `${origin}${path}`,
    socketUrl: (path) => `${origin.replace("http", "ws")}${path}`,
    openSocket: () => { throw new Error("unused") },
    request: async () => new Response(null),
    navigate: () => {},
  }
}

describe("gatewayFileRef", () => {
  let restore: (() => void) | null = null
  afterEach(() => { restore?.(); restore = null })

  it("accepts a registered file, a Todo attachment and the member route for one, root-relative", () => {
    expect(gatewayFileRef("/api/files/9c1f0f6e-1d2a-4f0a-9b3a-2f6e0a7c1b11", "shot.png")).toEqual({ url: "/api/files/9c1f0f6e-1d2a-4f0a-9b3a-2f6e0a7c1b11", name: "shot.png" })
    expect(gatewayFileRef("/api/work-items/TSK-12/attachments/wia_0123456789ab", "spec.pdf")).toEqual({ url: "/api/work-items/TSK-12/attachments/wia_0123456789ab", name: "spec.pdf" })
    expect(gatewayFileRef(memberAttachmentPath("TSK-12", "wia_0123456789ab"), "spec.pdf")?.url).toBe("/api/member/todos/TSK-12/attachments/wia_0123456789ab")
  })

  it("drops the byte route's own query, keeps nothing else of it, and refuses any other parameter", () => {
    expect(gatewayFileRef("/api/files/abc?inline=1")?.url).toBe("/api/files/abc")
    expect(gatewayFileRef("/api/files/abc?thumb=1&quality=low")?.url).toBe("/api/files/abc")
    expect(gatewayFileRef("/api/files/abc?poster=1")?.url).toBe("/api/files/abc")
    expect(gatewayFileRef("/api/work-items/TSK-1/attachments/wia_0123456789ab?download=1")?.url).toBe("/api/work-items/TSK-1/attachments/wia_0123456789ab")
    expect(gatewayFileRef("/api/files/abc?path=/etc/passwd")).toBeNull()
    expect(gatewayFileRef("/api/files/abc?inline=1&x=1")).toBeNull()
    expect(gatewayFileRef("/api/files/abc?inline=../x")).toBeNull()
  })

  it("reduces an absolute URL on the active gateway's own origin to its path, and refuses every other origin", () => {
    restore = installGatewayTransport(transportAt("https://gw.example"))
    expect(gatewayFileRef("https://gw.example/api/files/abc?inline=1", "a.png")).toEqual({ url: "/api/files/abc", name: "a.png" })
    expect(gatewayFileRef("https://other.example/api/files/abc")).toBeNull()
    expect(gatewayFileRef("http://gw.example/api/files/abc")).toBeNull()
    expect(gatewayFileRef("https://gw.example.evil.test/api/files/abc")).toBeNull()
    expect(gatewayFileRef("https://gw.example:8443/api/files/abc")).toBeNull()
    expect(gatewayFileRef("https://user@gw.example/api/files/abc")).toBeNull()
    expect(gatewayFileRef("https://gw.example//api/files/abc")).toBeNull()
    expect(sameOriginPath("https://gw.example/todos/TSK-1?x=1")).toBe("/todos/TSK-1?x=1")
    expect(sameOriginPath("https://other.example/todos")).toBeNull()
  })

  it("refuses traversal, double slashes, backslashes, fragments and encoded tricks", () => {
    for (const bad of [
      "/api/files/../files/abc",
      "/api/files/abc/..",
      "/api/files/./abc",
      "/api/files/..%2fabc",
      "/api/files/%2e%2e",
      "/api/files/a%2Fb",
      "/api/files/a%5Cb",
      "/api/files/abc#frag",
      "/api/files/abc/",
      "/api/files/",
      "/api/files",
      "//api/files/abc",
      "//evil.example/api/files/abc",
      "/api//files/abc",
      "/api/files//abc",
      "/api\\files/abc",
      "\\api\\files\\abc",
      "/api/files/a b",
      "/api/files/a\nb",
      "/api/files/abc?inline=1\n",
      "/api/work-items/TSK-1/attachments",
      "/api/work-items/TSK-1/attachments/a/b",
      "/api/work-items/../attachments/x",
      "/api/files/abc/meta",
      "/api/files/read?path=/etc/passwd",
      "/file?path=docs/a.md",
      "/etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "blob:https://gw.example/abc",
      "api/files/abc",
      "",
    ]) {
      expect(gatewayFileRef(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it("names a file by what it is given, trimmed and cleaned, else File", () => {
    expect(gatewayFileRef("/api/files/a", "  report\u0000.txt ")?.name).toBe("report.txt")
    expect(gatewayFileRef("/api/files/a")?.name).toBe("File")
    expect(gatewayFileRef("/api/files/a", "x".repeat(500))?.name).toHaveLength(200)
  })
})

describe("the viewer route address", () => {
  it("round-trips a file through /view?src=&name=, whatever the name holds", () => {
    const file = { url: "/api/files/a-b_c", name: "Screenshot & more #1?.png" }
    expect(viewHref(file)).toBe(`/view?src=%2Fapi%2Ffiles%2Fa-b_c&name=${encodeURIComponent(file.name).replace(/%20/g, "+")}`)
    expect(viewQueryFile(viewHref(file).slice("/view".length))).toEqual(file)
  })

  it("re-checks the address bar's src: anything but a gateway file is no file", () => {
    for (const search of ["", "?src=", "?src=/etc/passwd", "?src=https://evil.example/a.png", "?src=/api/files/../x", "?src=//evil.example/api/files/a", "?src=javascript:1", "?name=x"]) {
      expect(viewQueryFile(search), search).toBeNull()
    }
  })

  it("points a browser tab at the picture inline, and the bare address elsewhere", () => {
    expect(browserHref({ url: "/api/files/a", name: "a.png" }, true)).toBe("/api/files/a?inline=1")
    expect(browserHref({ url: "/api/files/a", name: "a.png" })).toBe("/api/files/a")
    expect(browserHref({ url: "/api/work-items/TSK-1/attachments/wia_0123456789ab", name: "a.png" }, true)).toBe("/api/work-items/TSK-1/attachments/wia_0123456789ab")
  })
})

describe("a file's served name", () => {
  it("reads filename* before filename, quoted or bare, and decodes the extended form", () => {
    expect(dispositionName('attachment; filename="notes.md"')).toBe("notes.md")
    expect(dispositionName("attachment; filename=notes.md")).toBe("notes.md")
    expect(dispositionName("attachment; filename*=UTF-8''caf%C3%A9.txt")).toBe("café.txt")
    expect(dispositionName('attachment; filename="plain.txt"; filename*=UTF-8\'\'real.txt')).toBe("real.txt")
    expect(dispositionName('attachment; filename="a \\"quoted\\" name.txt"')).toBe('a "quoted" name.txt')
  })

  it("is null when none is served, and never carries a directory or control characters", () => {
    expect(dispositionName(null)).toBeNull()
    expect(dispositionName("attachment")).toBeNull()
    expect(dispositionName('attachment; filename=""')).toBeNull()
    expect(dispositionName('attachment; filename="..\\\\..\\\\boot.ini"') ?? '').not.toMatch(/[\\/]/)
    expect(cleanFileName("a\u0000b\n.txt")).toBe("ab.txt")
    expect(cleanFileName("x".repeat(500))).toHaveLength(200)
    expect(cleanFileName("")).toBeNull()
  })
})
