import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import type { ServerResponse } from "node:http"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { damagedDatabase } from "../../shared/__tests__/registry-fault-fixtures.js"

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-registry-fault-api-"))
process.env.HUNDREDFOLD_HOME = home

const notify = vi.hoisted(() => vi.fn())
vi.mock("../../sessions/operator-notification.js", () => ({ notifyOperatorChannel: notify }))

const dbModule = await import("../../shared/db.js")
const names = await import("../hidden-department-names.js")
const helpers = await import("../route-helpers.js")
let api: typeof import("../api.js")
let fault: typeof import("../../shared/registry-fault.js")

const sendMessage = vi.fn(async () => undefined)
const context = {
  getConfig: () => ({ gateway: {}, engines: { default: "codex", codex: {} }, portal: { portalName: "Portal" } }),
  connectors: new Map([["chat", { name: "telegram", sendMessage, getHealth: () => ({ status: "running" }) }]]),
  startTime: Date.now(),
  gatewayAuthToken: "test-token-with-at-least-thirty-two-characters",
  hundredfoldHome: home,
  emit: vi.fn(),
  sessionManager: {
    getEngine: () => ({ name: "codex", run: vi.fn() }),
    getEngines: () => new Map(),
    getQueue: () => ({ getPendingCount: () => 0, getTransportState: (_key: string, state: string) => state }),
  },
} as unknown as import("../api.js").ApiContext

async function request(method: string, url: string, body?: unknown) {
  const encoded = body === undefined ? "" : JSON.stringify(body)
  const req = Object.assign(Readable.from(encoded ? [Buffer.from(encoded)] : []), {
    method,
    url,
    headers: {
      host: "gateway.test",
      authorization: `Bearer ${context.gatewayAuthToken}`,
      ...(encoded ? { "content-type": "application/json" } : {}),
    },
  })
  let status = 200
  const chunks: Buffer[] = []
  const res = {
    writeHead(code: number) { status = code; return this },
    setHeader() { return this },
    end(chunk?: string | Buffer) { if (chunk) chunks.push(Buffer.from(chunk)) },
  } as unknown as ServerResponse
  await api.handleApiRequest(req as never, res, context)
  return { status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any> }
}

/** Every registry statement from here on fails as it would against a file that is not a database. */
function corruptRegistry() {
  const registry = dbModule.initDb()
  const broken = damagedDatabase("header")
  const prepare = vi.spyOn(registry, "prepare").mockImplementation((sql: string) => broken.prepare(sql))
  return { prepare, close: vi.spyOn(registry, "close"), pragma: vi.spyOn(registry, "pragma") }
}

beforeAll(async () => {
  api = await import("../api.js")
  fault = await import("../../shared/registry-fault.js")
  dbModule.initDb()
}, 60_000)

beforeEach(() => {
  fault.__resetRegistryFaultForTest()
  notify.mockReset()
})

afterEach(() => { vi.restoreAllMocks() })

describe("a corrupted registry behind the API", () => {
  it("reports ok, with the session counts, while the registry reads", async () => {
    const status = await request("GET", "/api/status")
    expect(status.body).toMatchObject({ status: "ok", database: { status: "ok" }, sessions: { total: 0, running: 0 } })
  })

  it("reports a fault from the request error path and never closes or checkpoints the database", async () => {
    const registry = corruptRegistry()

    const failed = await request("GET", "/api/sessions")

    expect(failed.status).toBe(500)
    expect(fault.registryFaultState()).toMatchObject({ count: 1, message: "SQLITE_NOTADB: file is not a database" })
    expect(notify).toHaveBeenCalledOnce()

    registry.prepare.mockClear()
    const status = await request("GET", "/api/status")

    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ status: "degraded", database: { status: "fault", count: 1 } })
    expect(status.body.sessions).toBeUndefined()
    expect(registry.prepare).not.toHaveBeenCalled()
    expect(registry.close).not.toHaveBeenCalled()
    expect(registry.pragma).not.toHaveBeenCalled()
  })

  it("still answers a refusal, without what it quotes, which could be the name of a private board", () => {
    const sent: string[] = []
    const res = { writeHead() { return this }, end(chunk: Buffer) { sent.push(chunk.toString("utf8")) } } as unknown as ServerResponse
    const route = { method: "POST", pathname: "/api/cron", url: new URL("http://gateway.test/api/cron") }
    names.hideDepartmentNames(res, route, () => { throw new Error("file is not a database") })

    helpers.json(res, { error: 'department "hush" is private', code: "scope", department: "hush" }, 403)

    expect(sent).toEqual([JSON.stringify({ error: 'department "…" is private', code: "scope" })])
  })

  it("answers status as degraded when the status request is the first to meet the damage", async () => {
    corruptRegistry()
    const status = await request("GET", "/api/status")
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ status: "degraded", database: { status: "fault" } })
    expect(notify).toHaveBeenCalledOnce()
  })

  it("can still deliver the operator alert through the connector send route", async () => {
    const registry = corruptRegistry()

    const sent = await request("POST", "/api/connectors/chat/send", { channel: "1", text: "registry failing" })

    expect(sent.status).toBe(200)
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(registry.prepare).not.toHaveBeenCalled()
  })
})
