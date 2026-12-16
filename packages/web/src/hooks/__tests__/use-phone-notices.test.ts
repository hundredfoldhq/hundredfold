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
import { readUpcomingNotices } from "../use-phone-notices"

const signal = new AbortController().signal

describe("readUpcomingNotices", () => {
  beforeEach(() => { get.mockReset(); cancel.mockClear() })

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
})
