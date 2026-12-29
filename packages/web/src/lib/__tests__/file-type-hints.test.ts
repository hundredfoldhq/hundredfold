import { describe, expect, it } from "vitest"
import { fileTypeHint, rememberFileType } from "../file-type-hints"
import { gatewayFileRef } from "../gateway-file"

describe("file type hints", () => {
  it("remembers a type by address, without parameters, lowercased", () => {
    rememberFileType("/api/files/h1", "Application/PDF; charset=binary")
    expect(fileTypeHint("/api/files/h1")).toBe("application/pdf")
  })

  it("ignores anything that is not a MIME type", () => {
    rememberFileType("/api/files/h2", "not a type")
    rememberFileType("/api/files/h3", "")
    rememberFileType("/api/files/h4", undefined)
    expect(fileTypeHint("/api/files/h2")).toBeUndefined()
    expect(fileTypeHint("/api/files/h3")).toBeUndefined()
    expect(fileTypeHint("/api/files/h4")).toBeUndefined()
    expect(fileTypeHint(undefined)).toBeUndefined()
  })

  it("keeps the newest few hundred and forgets the oldest", () => {
    rememberFileType("/api/files/first", "image/png")
    for (let at = 0; at < 500; at++) rememberFileType(`/api/files/fill${at}`, "text/plain")
    expect(fileTypeHint("/api/files/first")).toBeUndefined()
    expect(fileTypeHint("/api/files/fill499")).toBe("text/plain")
  })

  it("is set by gatewayFileRef when the caller knows the type, and not for an address it refuses", () => {
    gatewayFileRef("/api/files/h5?inline=1", "Screenshot", "image/png")
    expect(fileTypeHint("/api/files/h5")).toBe("image/png")
    expect(gatewayFileRef("/etc/passwd", "x", "image/png")).toBeNull()
    expect(fileTypeHint("/etc/passwd")).toBeUndefined()
  })
})
