import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, holdNotice, registerNoticeSink, type NoticeSink } from "../notices"

describe("a held notice", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    clearNoticeSink()
    vi.useRealTimers()
  })

  it("waits for the first surface, and moves to the next for the time it has left", () => {
    holdNotice({ title: "Not paired" }, 10_000)
    vi.advanceTimersByTime(60_000)

    const gate = vi.fn<NoticeSink>()
    const leave = registerNoticeSink(gate)
    expect(gate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Not paired", level: "info", dismissAfterMs: 10_000 }))
    vi.advanceTimersByTime(4_000)
    leave()

    const app = vi.fn<NoticeSink>()
    registerNoticeSink(app)
    expect(app).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dismissAfterMs: 6_000 }))
  })

  it("is shown at once by a surface already there, and by none after its time or once closed", () => {
    const first = vi.fn<NoticeSink>()
    registerNoticeSink(first)
    holdNotice({ title: "One" }, 5_000)
    expect(first).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5_000)
    const later = vi.fn<NoticeSink>()
    registerNoticeSink(later)
    expect(later).not.toHaveBeenCalled()

    holdNotice({ title: "Two" }, 5_000)
    later.mock.calls[0]![0].onDismiss!()
    const after = vi.fn<NoticeSink>()
    registerNoticeSink(after)
    expect(after).not.toHaveBeenCalled()
  })
})
