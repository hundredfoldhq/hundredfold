/**
 * A real gateway with its own port and a temporary home, its people, and pages on their notes' live connections. The
 * test file mocks the helper's start, so that the helper runs in the test's process.
 */
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import yaml from "js-yaml"
import { connectPage, type Page } from "./socket-client.js"

export interface Person {
  cookie: string
  /** What a change of theirs is by. */
  slot: string
  id: string
}

export interface SocketWorld {
  base: string
  port: number
  db: import("better-sqlite3").Database
  token: string
  /** The operator, a second instance owner and a board member. */
  op: Person
  eve: Person
  mo: Person
  request: (who: Person | Record<string, string>, method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }>
  /** A new note of theirs, made the way the app makes one. */
  make: (who: Person, title?: string) => Promise<string>
  url: (noteId: string, query?: string) => string
  /** A page of theirs on the note. It has neither asked for the document nor been let in yet. */
  page: (who: Person | Record<string, string>, noteId: string, query?: string) => Page
  /** A page that has the document. */
  open: (who: Person, noteId: string) => Promise<Page>
  share: (noteId: string, who: Person, role: "read" | "edit") => void
  /** One more account, let in by an invite: an instance owner, or a member of `ops`. */
  join: (email: string, role: "owner" | "member") => Promise<Person>
  /** Shuts every page the world made. */
  closePages: () => void
  /** Stops the gateway, once however often it is asked. */
  stopGateway: () => Promise<void>
}

const PASSWORD = "correct horse battery staple"

async function freePort(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address() as net.AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

const isPerson = (who: Person | Record<string, string>): who is Person => "slot" in who

export async function startSocketWorld(): Promise<SocketWorld> {
  const home = process.env.HUNDREDFOLD_HOME!
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  fs.mkdirSync(path.join(home, "org", "ops"), { recursive: true })
  fs.writeFileSync(path.join(home, "org", "ops", "alice.yaml"),
    "name: alice\ndisplayName: Alice\ndepartment: ops\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n")
  fs.writeFileSync(path.join(home, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Live notes", operatorName: "Olive", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
  }))
  const { startGateway } = await import("../../../gateway/server.js")
  const { loadConfig } = await import("../../../shared/config.js")
  const stopGateway = await startGateway(loadConfig())
  const db = (await import("../../../shared/db.js")).initDb()
  const token = (await import("../../../gateway/auth.js")).readGatewayAuthToken(home)!

  const headersOf = (who: Person | Record<string, string>): Record<string, string> => (isPerson(who) ? { cookie: who.cookie } : who)
  const request: SocketWorld["request"] = async (who, method, url, body) => {
    const res = await fetch(`${base}${url}`, {
      method, signal: AbortSignal.timeout(10_000),
      headers: { origin: base, ...headersOf(who), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }

  const bearer = { authorization: `Bearer ${token}` }
  const accept = async (url: string, invited: object, email: string): Promise<Person> => {
    const invite = await request(bearer, "POST", url, { email, ...invited })
    const res = await fetch(`${base}/api/auth/invites/accept`, {
      method: "POST", headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ token: invite.body.link.split("#")[1], displayName: email.split("@")[0], password: PASSWORD }),
    })
    if (res.status !== 200) throw new Error(`${email} was not let in: ${res.status}`)
    const id = db.prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string
    return { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), id, slot: `user:${id}` }
  }
  const op = await accept("/api/people/invites", { instanceRole: "owner" }, "olive@example.test")
  const confirmed = await request(op, "PATCH", "/api/calendar/operator-account", { accountId: op.id, confirm: true })
  if (confirmed.status !== 200) throw new Error(`not confirmed: ${confirmed.status}`)
  const eve = await accept("/api/people/invites", { instanceRole: "owner" }, "eve@example.test")
  ;(await import("../../../work-items/store.js")).ensureDepartmentRegistered("ops")
  const mo = await accept("/api/boards/ops/invites", { role: "collaborator" }, "mo@example.test")

  let stopped: Promise<void> | undefined
  const pages = new Set<Page>()
  const url = (noteId: string, query = "version=1"): string => `ws://127.0.0.1:${port}/ws/human-notes/${noteId}?${query}`
  const page: SocketWorld["page"] = (who, noteId, query) => {
    const one = connectPage(url(noteId, query), headersOf(who), base)
    pages.add(one)
    return one
  }

  return {
    base, port, db, token, op, eve, mo, request, url, page,
    async make(who, title = "A note") {
      const made = await request(who, "POST", "/api/human-notes", { title })
      if (made.status !== 201) throw new Error(`not made: ${made.status} ${JSON.stringify(made.body)}`)
      return made.body.note.id
    },
    async open(who, noteId) {
      const one = page(who, noteId)
      await one.load()
      return one
    },
    join: (email, role) => (role === "owner"
      ? accept("/api/people/invites", { instanceRole: "owner" }, email)
      : accept("/api/boards/ops/invites", { role: "collaborator" }, email)),
    share: (noteId, who, role) => void db.prepare(
      "INSERT OR REPLACE INTO human_note_people (note_id, person, role, since) VALUES (?, ?, ?, ?)")
      .run(noteId, who.slot, role, new Date().toISOString()),
    closePages() {
      for (const one of pages) one.socket.terminate()
      pages.clear()
    },
    stopGateway: () => (stopped ??= stopGateway()),
  }
}
