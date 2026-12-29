import { afterEach, describe, expect, it, vi } from "vitest"

const request = vi.hoisted(() => vi.fn())
vi.mock("../gateway-transport", () => ({ gatewayTransport: () => ({ request }) }))

import { accountsApi, AccountsError } from "../accounts-api"

/* The screens tell one refusal from another by the code the gateway gives with its words (an own employee cannot be made until
 * it is settled which owner account is the operator), so the code must reach the error they get. */

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

afterEach(() => vi.clearAllMocks())

describe("an account call the gateway refuses", () => {
  it("gives the code that came with the words", async () => {
    request.mockResolvedValue(answer(409, { error: "Several owner accounts share the operator", code: "operator_account_unset" }))
    const error = await accountsApi.listOwnEmployees().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AccountsError)
    expect(error).toMatchObject({ status: 409, message: "Several owner accounts share the operator", code: "operator_account_unset" })
  })

  it("has no code where the gateway gave none, or gave one that is not words", async () => {
    request.mockResolvedValueOnce(answer(500, { error: "It broke" }))
    expect(await accountsApi.listOwnEmployees().catch((caught: unknown) => caught)).toMatchObject({ status: 500, code: undefined })
    request.mockResolvedValueOnce(answer(409, { error: "x", code: 7 }))
    expect(await accountsApi.listOwnEmployees().catch((caught: unknown) => caught)).toMatchObject({ code: undefined })
  })
})
