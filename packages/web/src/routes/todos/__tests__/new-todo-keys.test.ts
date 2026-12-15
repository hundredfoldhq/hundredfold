import { describe, expect, it } from "vitest"
import { createMoreHint, isCreateChord } from "../new-todo-keys"

const key = (over: Partial<Record<"key" | "metaKey" | "ctrlKey" | "altKey", unknown>>) =>
  ({ key: "Enter", metaKey: false, ctrlKey: false, altKey: false, ...over }) as Parameters<typeof isCreateChord>[0]

describe("new todo key chord", () => {
  it("words the hint per platform", () => {
    expect(createMoreHint("mac")).toBe("⇧⌘↵")
    expect(createMoreHint("windows")).toBe("Ctrl+Shift+Enter")
    expect(createMoreHint("linux")).toBe("Ctrl+Shift+Enter")
    expect(createMoreHint("other")).toBe("Ctrl+Shift+Enter")
  })

  it("accepts Command on a Mac and refuses Control", () => {
    expect(isCreateChord(key({ metaKey: true }), "mac")).toBe(true)
    expect(isCreateChord(key({ ctrlKey: true }), "mac")).toBe(false)
  })

  it.each(["windows", "linux"] as const)("accepts Control on %s and refuses the logo key", (platform) => {
    expect(isCreateChord(key({ ctrlKey: true }), platform)).toBe(true)
    expect(isCreateChord(key({ metaKey: true }), platform)).toBe(false)
  })

  it("ignores other keys", () => {
    expect(isCreateChord(key({ key: "a", ctrlKey: true }), "linux")).toBe(false)
    expect(isCreateChord(key({}), "linux")).toBe(false)
  })
})
