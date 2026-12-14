import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { NATIVE_MAX_RESPONSE_BYTES } from "@/platform/native-bridge"

describe("the native bridge's response cap", () => {
  it("is the one the shell enforces, so a viewer never reads a file the bridge would refuse", () => {
    const source = readFileSync(join(process.cwd(), "..", "shell", "src-tauri", "src", "commands.rs"), "utf8")
    const match = /const MAX_RESPONSE_BYTES: usize = (\d+) \* 1024 \* 1024;/.exec(source)
    expect(match).not.toBeNull()
    expect(Number(match?.[1]) * 1024 * 1024).toBe(NATIVE_MAX_RESPONSE_BYTES)
  })
})
