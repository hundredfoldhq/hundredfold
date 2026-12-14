import { describe, expect, it } from "vitest"
import { parseLogLine } from "../log-browser"

// The gateway writes ISO timestamps. A line it wrote must keep its level, so an error reads as an error.

describe("parseLogLine", () => {
  it("reads the gateway's ISO lines: time, level and message", () => {
    expect(parseLogLine("2026-12-14T06:01:57.126Z [ERROR] Engine exited", 3)).toEqual({
      id: "log-3",
      timestamp: "2026-12-14T06:01:57.126Z",
      level: "error",
      message: "Engine exited",
    })
    expect(parseLogLine("2026-12-14T06:01:57Z [WARN] Slow reply", 0).level).toBe("warn")
  })

  it("still reads the spaced form", () => {
    expect(parseLogLine("2026-03-07 12:00:00 [DEBUG] tick", 1)).toMatchObject({ timestamp: "2026-03-07 12:00:00", level: "debug", message: "tick" })
  })

  it("keeps a line it cannot read whole, as info with no time", () => {
    expect(parseLogLine("not a log line", 2)).toEqual({ id: "log-2", timestamp: "", level: "info", message: "not a log line" })
  })
})
