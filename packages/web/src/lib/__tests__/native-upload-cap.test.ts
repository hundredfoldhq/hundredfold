import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { refuseOversizeAttachments } from "@/lib/native-attachment-limit"
import { NATIVE_MAX_UPLOAD_BYTES } from "@/platform/native-bridge"

const MiB = 1024 * 1024

/** A file that reports a size without holding the bytes. */
function fileOfSize(name: string, size: number): File {
  const file = new File(["x"], name, { type: "image/png" })
  Object.defineProperty(file, "size", { value: size })
  return file
}

afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__ })

describe("the native bridge's upload cap", () => {
  it("is the one the shell enforces, so an attachment is refused before the shell would", () => {
    const source = readFileSync(join(process.cwd(), "..", "shell", "src-tauri", "src", "commands.rs"), "utf8")
    const match = /const MAX_UPLOAD_BYTES: usize = (\d+) \* 1024 \* 1024;/.exec(source)
    expect(match).not.toBeNull()
    expect(Number(match?.[1]) * MiB).toBe(NATIVE_MAX_UPLOAD_BYTES)
    // The shell's request cap leaves room for the multipart framing around a file of exactly that size.
    expect(source).toMatch(/const MAX_REQUEST_BYTES: usize = MAX_UPLOAD_BYTES \+ MAX_REQUEST_FRAMING_BYTES;/)
  })
})

describe("refuseOversizeAttachments", () => {
  it("refuses a file between the shell's cap and the gateway's 50 MB, naming the file, its size and the limit", () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    const big = fileOfSize("scan.png", 10.1 * MiB)
    const small = fileOfSize("note.png", 6.5 * MiB)
    const { accepted, error } = refuseOversizeAttachments([big, small])
    expect(accepted).toEqual([small])
    expect(error).toBe("scan.png (10.1 MB) is too large to attach in the app, which sends files up to 8 MB.")
  })

  it("never shows a file just over the cap as the cap itself", () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    const { error } = refuseOversizeAttachments([fileOfSize("x.bin", NATIVE_MAX_UPLOAD_BYTES + 1024)])
    expect(error).toBe("x.bin (8.1 MB) is too large to attach in the app, which sends files up to 8 MB.")
  })

  it("takes a file of exactly the cap", () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    const exact = fileOfSize("exact.png", NATIVE_MAX_UPLOAD_BYTES)
    expect(refuseOversizeAttachments([exact])).toEqual({ accepted: [exact], error: null })
  })

  it("counts several refused files in one message", () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    const { accepted, error } = refuseOversizeAttachments([fileOfSize("a.png", 9 * MiB), fileOfSize("b.png", 20 * MiB)])
    expect(accepted).toEqual([])
    expect(error).toBe("2 files are too large to attach in the app, which sends files up to 8 MB.")
  })

  it("leaves a browser alone: the gateway's own limit answers there", () => {
    const big = fileOfSize("scan.png", 40 * MiB)
    expect(refuseOversizeAttachments([big])).toEqual({ accepted: [big], error: null })
  })
})
