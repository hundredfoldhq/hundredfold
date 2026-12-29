import { afterEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"
import { announceReload } from "../reload-notice"

afterEach(clearNoticeSink)

describe("what a connector reload says", () => {
  it.each([
    [{ stopped: [], started: [], errors: [] }, "info", "No connector instances to reload", undefined],
    [{ stopped: ["a"], started: ["a", "b"], errors: [] }, "info", "Connectors reloaded", "Stopped: a\nStarted: a, b"],
    [{ stopped: [], started: [], errors: ["a: refused"] }, "error", "Connector reload reported errors", "Errors: a: refused"],
  ])("%o", (result, level, title, description) => {
    const said = vi.fn()
    registerNoticeSink(said)
    announceReload(result)
    expect(said).toHaveBeenCalledWith(expect.objectContaining({ level, title, description }))
  })
})
