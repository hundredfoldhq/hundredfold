import { describe, expect, it, vi } from "vitest"
import { api } from "../api"

/* One Todo's answer carries its project beside `workItem` (specs/018-todo-projects/contracts/http.md), and the pages
 * read it on the Todo, as they do on a list row and a tree node. */

const request = vi.hoisted(() => vi.fn())
vi.mock("../gateway-transport", () => ({ gatewayTransport: () => ({ request, profile: { id: "test" } }) }))

const answer = (body: unknown) => request.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }))
const website = { id: "prj_1", ref: "platform:website", name: "Website", archived: false }

describe("getWorkItem", () => {
  it("puts the project on the Todo", async () => {
    answer({ workItem: { id: "A-1" }, project: website, events: [] })
    expect((await api.getWorkItem("A-1")).workItem.project).toEqual(website)
  })

  it("reads no project as none, over anything the row said", async () => {
    answer({ workItem: { id: "A-1", project: website }, project: null, events: [] })
    expect((await api.getWorkItem("A-1")).workItem.project).toBeNull()
  })

  it("leaves an answer without the key as it came, as a gateway from before projects sends", async () => {
    answer({ workItem: { id: "A-1" }, events: [] })
    expect((await api.getWorkItem("A-1")).workItem).toEqual({ id: "A-1" })
  })
})
