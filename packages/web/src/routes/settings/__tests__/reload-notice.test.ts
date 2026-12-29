import { afterEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"
import { announceReload } from "../reload-notice"

afterEach(() => clearNoticeSink())

describe("what reloading the connectors says", () => {
  it.each([
    ["nothing to reload", { stopped: [], started: [], errors: [] }, "info", undefined],
    ["a clean reload", { stopped: ["a"], started: ["a", "b"], errors: [] }, "success", "Stopped: a\nStarted: a, b"],
    ["some that failed", { stopped: [], started: ["a"], errors: ["b: refused"] }, "warning", "Started: a\nErrors: b: refused"],
    ["nothing but failures", { stopped: [], started: [], errors: ["b: refused"] }, "error", "Errors: b: refused"],
  ] as const)("gives %s its level and a line for each part", (_name, result, level, description) => {
    const said = vi.fn()
    registerNoticeSink(said)

    announceReload({ stopped: [...result.stopped], started: [...result.started], errors: [...result.errors] })

    expect(said.mock.calls[0]![0]).toMatchObject({ level })
    expect(said.mock.calls[0]![0].description).toBe(description)
  })
})
