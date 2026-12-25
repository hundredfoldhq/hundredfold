import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMemberSource } from "../member-source"

/* What a board member's session sends for each project write: the member routes, and only those. */

const request = vi.hoisted(() => vi.fn())
vi.mock("../gateway-transport", () => ({ gatewayTransport: () => ({ request }) }))

function ok(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function calls(): { path: string; method: string; body: unknown }[] {
  return request.mock.calls.map(([path, init]) => ({
    path: path as string,
    method: ((init as RequestInit | undefined)?.method ?? "GET").toUpperCase(),
    body: typeof (init as RequestInit | undefined)?.body === "string" ? JSON.parse((init as RequestInit).body as string) : undefined,
  }))
}

const source = createMemberSource()
const send = (path: string, method: string, body?: unknown) =>
  source(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) })

beforeEach(() => {
  request.mockImplementation(async () => ok({ workItem: { id: "A-1" } }))
})
afterEach(() => vi.clearAllMocks())

describe("a member's project writes", () => {
  it("makes, renames, archives and un-archives on the member's routes", async () => {
    await send("/api/departments/platform/projects", "POST", { name: "Website" })
    await send("/api/projects/prj_1", "PATCH", { name: "Site" })
    await send("/api/projects/prj_1/archive", "POST", { confirm: true })
    await send("/api/projects/prj_1/unarchive", "POST", {})
    expect(calls().map((call) => [call.method, call.path])).toEqual([
      ["POST", "/api/member/boards/platform/projects"],
      ["PATCH", "/api/member/projects/prj_1"],
      ["POST", "/api/member/projects/prj_1/archive"],
      ["POST", "/api/member/projects/prj_1/unarchive"],
    ])
    expect(calls()[2]!.body).toEqual({ confirm: true })
  })

  it("files a Todo by the member's project route, answering as an edit does", async () => {
    const res = await send("/api/work-items/A-1", "PATCH", { department: "platform:website", expectedVersion: 3, idempotencyKey: "k" })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/project", method: "PUT", body: { project: "platform:website" } }])
    expect(await res.json()).toEqual({ workItem: { id: "A-1" }, replayed: false })
  })

  it("never turns a department move or a wider edit into a filing", async () => {
    await send("/api/work-items/A-1", "PATCH", { department: "platform", expectedVersion: 3, idempotencyKey: "k" })
    await send("/api/work-items/A-1", "PATCH", { department: "platform:website", title: "x", expectedVersion: 3, idempotencyKey: "k" })
    expect(calls().map((call) => call.path)).toEqual(["/api/member/todos/A-1", "/api/member/todos/A-1"])
  })

  it("files a new Todo in a project on its department's board, keeping the ref", async () => {
    await send("/api/work-items", "POST", { title: "New", department: "platform:website" })
    expect(calls()).toEqual([{ path: "/api/member/boards/platform/todos", method: "POST", body: { title: "New", department: "platform:website" } }])
  })
})

describe("a member and a department with spaces in its name", () => {
  it("lists a project's board on its department's, narrowed to the project", async () => {
    await send("/api/work-items?department=Customer+Success%3Aonboarding", "GET")
    expect(calls()[0]!.path).toBe("/api/member/boards/Customer%20Success/todos?is.project=Customer+Success%3Aonboarding")
  })

  it("files a new Todo there, keeping the ref", async () => {
    await send("/api/work-items", "POST", { title: "New", department: "Customer Success:onboarding" })
    expect(calls()).toEqual([{ path: "/api/member/boards/Customer%20Success/todos", method: "POST", body: { title: "New", department: "Customer Success:onboarding" } }])
  })
})
