import { beforeEach, describe, expect, it, vi } from "vitest"
import { TodoDetachError, detachTodoSession, reattachTodoSession } from "../todo-session-detach-api"

const fetchMock = vi.fn()
vi.mock("@/lib/auth", () => ({ authFetch: (...a: unknown[]) => fetchMock(...a) }))
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => fetchMock.mockReset())

describe("todo session detach wire", () => {
  it("posts an explicit stop to the contract path", async () => {
    fetchMock.mockResolvedValue(json(200, { detached: true }))
    await detachTodoSession("TSK-1", "s/1", true)
    expect(fetchMock).toHaveBeenCalledWith("/api/work-items/TSK-1/sessions/s%2F1/detach", expect.objectContaining({ method: "POST", body: '{"stop":true}' }))
  })

  it("leaves stop out when no choice was made, so the gateway can ask", async () => {
    fetchMock.mockResolvedValue(json(200, { detached: true }))
    await detachTodoSession("TSK-1", "s1")
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({})
    fetchMock.mockClear()
    await detachTodoSession("TSK-1", "s1", false)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ stop: false })
  })

  it("posts the re-attach", async () => {
    fetchMock.mockResolvedValue(json(200, { reattached: true }))
    await reattachTodoSession("TSK-1", "s1")
    expect(fetchMock.mock.calls[0][0]).toBe("/api/work-items/TSK-1/sessions/s1/reattach")
  })

  it("keeps the server's text, code and status on a refusal", async () => {
    fetchMock.mockResolvedValue(json(409, { error: "Choose.", code: "STOP_CHOICE_REQUIRED", sessionId: "s1", status: "running" }))
    const err = await detachTodoSession("TSK-1", "s1", false).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TodoDetachError)
    expect(err).toMatchObject({ status: 409, message: "Choose.", code: "STOP_CHOICE_REQUIRED", sessionStatus: "running" })
  })

  it("falls back to the HTTP status when the body is not JSON", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error("no") } })
    await expect(reattachTodoSession("TSK-1", "s1")).rejects.toMatchObject({ message: "API error: 502", code: null })
  })
})
