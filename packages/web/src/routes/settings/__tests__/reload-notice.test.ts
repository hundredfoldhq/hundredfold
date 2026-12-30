import { afterEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"
import { announceReload } from "../reload-notice"

afterEach(() => clearNoticeSink())

describe("what reloading the connectors says", () => {
  it.each([
    ["nothing to reload", { stopped: [], started: [], errors: [] }, "info", "No connector instances to reload", undefined],
    ["a clean reload", { stopped: ["a"], started: ["a", "b"], errors: [] }, "success", "Connectors reloaded", "Stopped: a\nStarted: a, b"],
    ["some that failed", { stopped: [], started: ["a"], errors: ["b: refused"] }, "warning", "Connector reload reported errors", "Started: a\nErrors: b: refused"],
    ["nothing but failures", { stopped: [], started: [], errors: ["b: refused"] }, "error", "Connector reload reported errors", "Errors: b: refused"],
  ] as const)("gives %s its level, its title and a line for each part", (_name, result, level, title, description) => {
    const said = vi.fn()
    registerNoticeSink(said)

    announceReload({ stopped: [...result.stopped], started: [...result.started], errors: [...result.errors] })

    expect(said.mock.calls[0]![0]).toMatchObject({ level, title })
    expect(said.mock.calls[0]![0].description).toBe(description)
    expect(said.mock.calls[0]![0].dismissAfterMs).toBe(description ? 15_000 : undefined)
  })
})
