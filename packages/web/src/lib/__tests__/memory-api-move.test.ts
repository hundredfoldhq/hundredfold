import { afterEach, describe, expect, it, vi } from "vitest"

const request = vi.hoisted(() => vi.fn())
vi.mock("../gateway-transport", () => ({ gatewayTransport: () => ({ request, profile: { id: "p" } }) }))

import { memoryApi } from "../memory-api"

/* A move out of a private store is asked for twice: the gateway first answers who would be able to read it, and moves it
 * only for a request that says yes. */

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
const sent = () => JSON.parse((request.mock.calls.at(-1)![1] as RequestInit).body as string) as unknown

afterEach(() => vi.clearAllMocks())

describe("a move", () => {
  it("carries the readers the gateway names with its question", async () => {
    request.mockResolvedValue(answer(409, { error: "Send confirm: true to move it.", code: "confirm_move", readers: ["Pia"], otherReaders: 2 }))
    const error = await memoryApi.move("mem_1", "company", 3).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ status: 409, code: "confirm_move", readers: ["Pia"], otherReaders: 2 })
    expect(sent()).toEqual({ store: "company", version: 3 })
  })

  it("says yes only when told to", async () => {
    request.mockResolvedValue(answer(200, { entry: {} }))
    await memoryApi.move("mem_1", "company", 3, true)
    expect(sent()).toEqual({ store: "company", version: 3, confirm: true })
  })
})
