/**
 * With no orders a calendar is placed as it always was (SC-004): every placement the other placer tests make is made again with an empty
 * list, and the two are compared, then the tests themselves run.
 */

import { vi } from "vitest"

vi.mock("../place.js", async (original) => {
  const real = await original<typeof import("../place.js")>()
  const { expect } = await import("vitest")
  const placeSince: typeof real.placeSince = (input, now, mode, open) => {
    const result = real.placeSince(input, now, mode, open)
    expect(real.placeSince({ ...input, orders: [] }, now, mode, open)).toEqual(result)
    return result
  }
  const place: typeof real.place = (input, now, mode) => {
    const { open: _open, ...result } = placeSince(input, now, mode, undefined)
    return result
  }
  return { ...real, placeSince, place }
})

await import("./edges.test.js")
await import("./freed.test.js")
await import("./lapsed-blocks.test.js")
await import("./late-and-sprint.test.js")
await import("./modes.test.js")
await import("./occurrence-deadline.test.js")
await import("./order.test.js")
await import("./preferred-time.test.js")
await import("./preview-time.test.js")
await import("./risk.test.js")
