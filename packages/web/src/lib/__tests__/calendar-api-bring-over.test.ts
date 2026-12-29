import { beforeEach, describe, expect, it, vi } from "vitest"
import { bringOver, type BringOverWire } from "../calendar-api"

const authFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authFetch: (...args: unknown[]) => authFetch(...args),
}))

const preview = (patch: Partial<BringOverWire> = {}): BringOverWire => ({
  fingerprint: "fp1", from: "user:ada", moves: {}, deleted: {}, left: [],
  named: { schedules: [] }, privateWords: 0,
  zones: { from: "UTC", to: "UTC", differ: false },
  keepsClockTime: { workHours: [], changedDays: 0, repeats: 0 },
  turnsOnOperator: false, closesOnly: false, replacedReasons: 0, takesZone: false, ...patch,
})

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

beforeEach(() => authFetch.mockReset())

describe("Bring over's answer", () => {
  it("hands back the calendar file the gateway could not move as unfinished", async () => {
    authFetch.mockResolvedValue(reply({ ...preview(), moved: true, unfinished: ["calendar file"] }))
    await expect(bringOver("fp1")).resolves.toMatchObject({ kind: "moved", unfinished: ["calendar file"] })
    const [path, init] = authFetch.mock.calls[0] as [string, RequestInit]
    expect(path).toBe("/api/calendar/bring-over")
    expect(init).toMatchObject({ method: "POST", body: JSON.stringify({ fingerprint: "fp1" }) })
  })

  it("has nothing unfinished when the gateway moved everything without saying so", async () => {
    authFetch.mockResolvedValue(reply({ ...preview(), moved: true }))
    await expect(bringOver("fp1")).resolves.toMatchObject({ kind: "moved", unfinished: [] })
  })
})
