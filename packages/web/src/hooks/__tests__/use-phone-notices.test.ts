import { beforeEach, describe, expect, it, vi } from "vitest"

/** When the app learns the session is over, it takes back what the phone holds; being offline is not that. */

const get = vi.fn()
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api")
  return { ...actual, get: (...args: unknown[]) => get(...args) }
})
const cancel = vi.fn(async (..._args: unknown[]) => undefined)
vi.mock("@/platform/phone-notices", async () => {
  const actual = await vi.importActual<typeof import("@/platform/phone-notices")>("@/platform/phone-notices")
  return { ...actual, cancelPhoneNotices: (...args: unknown[]) => cancel(...args) }
})

import { ApiError } from "@/lib/api"
import { phoneNoticeEpoch, syncPhoneNotices } from "@/platform/phone-notices"
import { readUpcomingNotices } from "../use-phone-notices"

const signal = new AbortController().signal

describe("readUpcomingNotices", () => {
  beforeEach(() => { get.mockReset(); cancel.mockClear() })

  // A 403 or 404 reads as no notices (asked: false), which the sync then clears; a 401 cancels at once.
  it.each([401, 403, 404])("a %i takes everything back", async (status) => {
    get.mockRejectedValue(new ApiError(status, "no"))
    if (status === 401) await expect(readUpcomingNotices(signal)).rejects.toBeInstanceOf(ApiError)
    else expect(await readUpcomingNotices(signal)).toMatchObject({ asked: false, notices: [] })
    if (status === 401) expect(cancel).toHaveBeenCalledTimes(1)
  })

  it("a 500 and no network leave what the phone holds alone", async () => {
    get.mockRejectedValueOnce(new ApiError(500, "down"))
    await expect(readUpcomingNotices(signal)).rejects.toBeInstanceOf(ApiError)
    get.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    await expect(readUpcomingNotices(signal)).rejects.toBeInstanceOf(TypeError)
    expect(cancel).not.toHaveBeenCalled()
  })

  it("carries the epoch it was read in, so a later sign-out refuses it", async () => {
    get.mockResolvedValue({ owner: "x", asked: true, notices: [] })
    const read = await readUpcomingNotices(signal)
    expect(typeof read.epoch).toBe("number")
  })

  it("a late 401 from a session that has ended does not take back the next one's notices", async () => {
    const held = new Set<number>()
    const bridge = {
      permission: async () => "granted" as const, requestPermission: async () => "granted" as const, createChannel: async () => undefined,
      pending: async () => [...held].map((id) => ({ id })), schedule: async (o: { id: number }) => { held.add(o.id) },
      cancel: async (ids: number[]) => { for (const id of ids) held.delete(id) }, removeShown: async () => undefined, onOpen: async () => () => undefined,
    }
    let failOld: (error: unknown) => void = () => undefined
    get.mockImplementationOnce(() => new Promise((_, reject) => { failOld = reject }))
    const oldRead = readUpcomingNotices(signal)
    // The real one (the module above is mocked for the 401 path): a sign-out bumps the session.
    const actual = await vi.importActual<typeof import("@/platform/phone-notices")>("@/platform/phone-notices")
    await actual.cancelPhoneNotices(bridge)
    const wire = { owner: "x", asked: true, notices: [{ kind: "block_start", title: "t", body: "b", key: "k", at: "2099-01-01T00:00:00.000Z", dueAt: "2099-01-01T00:00:00.000Z" }] }
    get.mockResolvedValueOnce(wire)
    const newRead = await readUpcomingNotices(signal) // signed in again
    failOld(new ApiError(401, "late"))
    await expect(oldRead).rejects.toBeInstanceOf(ApiError)
    expect(cancel).not.toHaveBeenCalled()
    expect(newRead.epoch).toBe(phoneNoticeEpoch())
    expect(await syncPhoneNotices(bridge, newRead, Date.now(), newRead.epoch)).toBe("scheduled")
    expect(held.size).toBe(1)
  })
})
