import { beforeEach, describe, expect, it, vi } from "vitest"
import type { NativePhoneNotices } from "../native-bridge"
import { cancelPhoneNotices, dismissPhoneNotice, phoneNoticeEpoch, phoneNoticeId, syncPhoneNotices, type UpcomingNoticeWire } from "../phone-notices"

/** What the app asks of the phone for calendar notices: set ahead, taken back, and asked for only once wanted. */

function fakePhone(permission: "granted" | "denied" | "prompt", answer: "granted" | "denied" | "prompt" = "granted") {
  const held = new Map<number, { title: string; body: string; date: string }>()
  const calls: string[] = []
  let current = permission
  const bridge: NativePhoneNotices = {
    permission: async () => current,
    requestPermission: async () => { calls.push("request"); current = answer; return answer },
    createChannel: vi.fn(async () => undefined),
    pending: async () => [...held.keys()].map((id) => ({ id })),
    schedule: vi.fn(async (options) => { held.set(options.id, { title: options.title, body: options.body, date: options.schedule.at.date }) }),
    cancel: vi.fn(async (ids: number[]) => { for (const id of ids) held.delete(id) }),
    removeShown: vi.fn(async () => undefined),
    onOpen: async () => () => undefined,
  }
  return { bridge, held, calls }
}

const NOW = Date.parse("2027-01-04T09:00:00.000Z")
const notice = (key: string, dueAt: string, title = `Starting: ${key}`): UpcomingNoticeWire =>
  ({ kind: "block_start", title, body: "until later", key, at: dueAt, dueAt })

describe("syncPhoneNotices", () => {
  beforeEach(() => vi.restoreAllMocks())

  it("sets each coming notice on the phone for its time, without a push service, and not those already past", async () => {
    const { bridge, held } = fakePhone("granted")
    const outcome = await syncPhoneNotices(bridge, {
      asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z"), notice("b", "2027-01-04T08:00:00.000Z"), notice("c", "2027-01-04T11:00:00.000Z")],
    }, NOW)
    expect(outcome).toBe("scheduled")
    expect([...held.values()].map((entry) => [entry.title, entry.date])).toEqual([
      ["Starting: a", "2027-01-04T10:00:00.000Z"], ["Starting: c", "2027-01-04T11:00:00.000Z"],
    ])
    expect(bridge.schedule).toHaveBeenCalledWith(expect.objectContaining({
      channelId: "calendar-notices", extra: { path: "/calendar" }, schedule: { at: { date: "2027-01-04T10:00:00.000Z", repeating: false, allowWhileIdle: true } },
    }))
  })

  it("keeps the lock screen private: the channel hides the words on a locked phone", async () => {
    const { bridge } = fakePhone("granted")
    await syncPhoneNotices(bridge, { asked: true, notices: [] }, NOW)
    expect(bridge.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: "calendar-notices", visibility: 0 }))
  })

  it("takes back what it set even when the phone's own list of pending ones shows none", async () => {
    const { bridge, held } = fakePhone("granted")
    bridge.pending = async () => []
    await syncPhoneNotices(bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z")] }, NOW)
    await syncPhoneNotices(bridge, { asked: true, notices: [notice("b", "2027-01-04T12:00:00.000Z")] }, NOW)
    expect([...held.values()].map((entry) => entry.title)).toEqual(["Starting: b"])
    await cancelPhoneNotices(bridge)
    expect(held.size).toBe(0)
  })

  it("replaces what it set before: a block moved or removed is not left at its old time", async () => {
    const { bridge, held } = fakePhone("granted")
    await syncPhoneNotices(bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z"), notice("b", "2027-01-04T12:00:00.000Z")] }, NOW)
    await syncPhoneNotices(bridge, { asked: true, notices: [notice("a", "2027-01-04T10:30:00.000Z")] }, NOW)
    expect([...held.values()].map((entry) => entry.date)).toEqual(["2027-01-04T10:30:00.000Z"])
  })

  it("overlapping reads do not take back one another's", async () => {
    const { bridge, held } = fakePhone("granted")
    const wire = { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z"), notice("b", "2027-01-04T12:00:00.000Z")] }
    await Promise.all([syncPhoneNotices(bridge, wire, NOW), syncPhoneNotices(bridge, wire, NOW)])
    expect(held.size).toBe(2)
  })

  it("takes everything back when the person has turned notices off, and never asks the phone for permission", async () => {
    const { bridge, held, calls } = fakePhone("prompt")
    held.set(1, { title: "old", body: "", date: "" })
    expect(await syncPhoneNotices(bridge, { asked: false, notices: [] }, NOW)).toBe("off")
    expect(held.size).toBe(0)
    expect(calls).toEqual([])
  })

  it("asks the phone once notices are wanted and it has not been answered, then sets them", async () => {
    const { bridge, held, calls } = fakePhone("prompt", "granted")
    expect(await syncPhoneNotices(bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z")] }, NOW)).toBe("scheduled")
    expect(calls).toEqual(["request"])
    expect(held.size).toBe(1)
  })

  it("holds nothing when the phone refuses, whether it was just asked or had said no before, and does not ask again", async () => {
    const asked = fakePhone("prompt", "denied")
    asked.held.set(1, { title: "old", body: "", date: "" })
    expect(await syncPhoneNotices(asked.bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z")] }, NOW)).toBe("refused")
    expect(asked.held.size).toBe(0)
    const before = fakePhone("denied")
    expect(await syncPhoneNotices(before.bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z")] }, NOW)).toBe("refused")
    expect(before.calls).toEqual([])
    expect(before.held.size).toBe(0)
  })
})

describe("what is taken back", () => {
  it("cancelPhoneNotices clears everything scheduled, and does nothing where there is no phone", async () => {
    const { bridge, held } = fakePhone("granted")
    await syncPhoneNotices(bridge, { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z")] }, NOW)
    await cancelPhoneNotices(bridge)
    expect(held.size).toBe(0)
    await expect(cancelPhoneNotices(undefined)).resolves.toBeUndefined()
  })

  it("a notice shown in the app is taken off the phone by the same number it was set under", async () => {
    const { bridge } = fakePhone("granted")
    ;(window as unknown as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", phoneNotices: bridge }
    try {
      await dismissPhoneNotice({ kind: "block_start", key: "abc" })
      const id = phoneNoticeId({ kind: "block_start", key: "abc" })
      expect(bridge.cancel).toHaveBeenCalledWith([id])
      expect(bridge.removeShown).toHaveBeenCalledWith([id])
      expect(id).toBeGreaterThan(0)
      expect(id).toBeLessThan(2 ** 31)
      expect(phoneNoticeId({ kind: "daily_plan", key: "abc" })).not.toBe(id)
    } finally {
      delete (window as unknown as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    }
  })
})

describe("a session that ends while notices are being set", () => {
  const three = { asked: true, notices: [notice("a", "2027-01-04T10:00:00.000Z"), notice("b", "2027-01-04T11:00:00.000Z"), notice("c", "2027-01-04T12:00:00.000Z")] }

  it("a cancel in the middle of a replacement stops it, and nothing is left set", async () => {
    const { bridge, held } = fakePhone("granted")
    const schedule = bridge.schedule
    let scheduled = 0
    let cancelling: Promise<void> | undefined
    bridge.schedule = vi.fn(async (options) => {
      await schedule(options)
      if (++scheduled === 1) cancelling = cancelPhoneNotices(bridge)
    })
    await syncPhoneNotices(bridge, three, NOW)
    await cancelling
    expect(scheduled).toBe(1)
    expect(held.size).toBe(0)
  })

  it("a read that began before the cancel and resolves after it sets nothing", async () => {
    const { bridge, held } = fakePhone("granted")
    const epoch = phoneNoticeEpoch()
    await cancelPhoneNotices(bridge)
    await syncPhoneNotices(bridge, three, NOW, epoch)
    expect(held.size).toBe(0)
    expect(bridge.schedule).not.toHaveBeenCalled()
  })

  it("a read begun after someone signs in again sets notices as normal", async () => {
    const { bridge, held } = fakePhone("granted")
    await cancelPhoneNotices(bridge)
    expect(await syncPhoneNotices(bridge, three, NOW, phoneNoticeEpoch())).toBe("scheduled")
    expect(held.size).toBe(3)
  })
})
