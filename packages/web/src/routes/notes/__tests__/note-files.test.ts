import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sendFile } from "../human/api"
import { noteFiles } from "../human/files"

vi.mock("../human/api", () => ({ sendFile: vi.fn(), fetchFile: vi.fn() }))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.mocked(sendFile).mockReset()
})

const answer = (status: number) => new Response(null, { status })

async function put(...statuses: number[]) {
  for (const status of statuses) vi.mocked(sendFile).mockResolvedValueOnce(answer(status))
  const said: (string | undefined)[] = []
  const files = noteFiles("n1", (failed) => said.push(failed))
  await files.set("one", new Blob(["x"]))
  await vi.advanceTimersByTimeAsync(0)
  return { files, said }
}

describe("a file put into a note", () => {
  it("is sent again by itself after a failure that may pass", async () => {
    const { files, said } = await put(500, 500, 200)
    expect(files.waiting).toBe(1)
    expect(said.at(-1)).toBe("A file was not saved.")
    await vi.advanceTimersByTimeAsync(5000)
    expect(sendFile).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(files.waiting).toBe(0)
    expect(said.at(-1)).toBeUndefined()
  })

  it("is tried again soon after an earlier one has arrived", async () => {
    const { files } = await put(500, 500, 200, 500, 200)
    await vi.advanceTimersByTimeAsync(15_000)
    await files.set("two", new Blob(["y"]))
    await vi.advanceTimersByTimeAsync(5000)
    expect(files.waiting).toBe(0)
  })

  it.each([403, 400, 413])("is not waited for once refused with %i, and says so until dismissed", async (status) => {
    const { files, said } = await put(status, 200)
    expect(files.waiting).toBe(0)
    await files.set("two", new Blob(["y"]))
    await vi.advanceTimersByTimeAsync(0)
    expect(said.at(-1)).toMatch(status === 413 ? "25 MB" : "not saved")
    files.dismiss()
    expect(said.at(-1)).toBeUndefined()
  })
})
