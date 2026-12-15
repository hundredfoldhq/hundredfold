import { beforeEach, describe, expect, it, vi } from "vitest"
import { loadCommandMru, recordCommandUse } from "../command-history"

describe("the commands run last", () => {
  beforeEach(() => localStorage.clear())

  it("starts empty", () => {
    expect(loadCommandMru()).toEqual([])
  })

  it("keeps the newest first and moves a repeat to the front", () => {
    recordCommandUse("a")
    recordCommandUse("b")
    recordCommandUse("c")
    recordCommandUse("a")
    expect(loadCommandMru()).toEqual(["a", "c", "b"])
  })

  it("persists in localStorage, by command id", () => {
    recordCommandUse("new-chat")
    expect(JSON.parse(localStorage.getItem("hundredfold-command-mru") ?? "[]")).toEqual(["new-chat"])
  })

  it("is bounded", () => {
    for (let index = 0; index < 40; index += 1) recordCommandUse(`c${index}`)
    const kept = loadCommandMru()
    expect(kept.length).toBeLessThanOrEqual(20)
    expect(kept[0]).toBe("c39")
  })

  it("survives a store holding something else", () => {
    localStorage.setItem("hundredfold-command-mru", "{not json")
    expect(loadCommandMru()).toEqual([])
    localStorage.setItem("hundredfold-command-mru", JSON.stringify({ a: 1 }))
    expect(loadCommandMru()).toEqual([])
    localStorage.setItem("hundredfold-command-mru", JSON.stringify(["a", 3, null, "b"]))
    expect(loadCommandMru()).toEqual(["a", "b"])
  })

  it("does not throw when the store refuses a write", () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full") })
    expect(() => recordCommandUse("a")).not.toThrow()
    set.mockRestore()
  })
})
