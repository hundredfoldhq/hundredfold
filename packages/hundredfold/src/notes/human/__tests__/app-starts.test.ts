import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { Owner } from "../../../accounts/__tests__/operator-world.js"
import type { AccessWorld } from "./access-world.js"

/**
 * T043 (specs/025-notes-canvas: FR-048, data-model.md "human_note_app_starts"): who pressed Start for a page of an app,
 * asked on a real gateway with its own port and a temporary home.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-app-starts-"))

let w: AccessWorld
let owners: typeof import("../../../accounts/__tests__/operator-world.js")
let rows: typeof import("../note-rows.js")

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  owners = await import("../../../accounts/__tests__/operator-world.js")
  rows = await import("../note-rows.js")
  w.h.context.humanNotes = (await import("./in-process.js")).testNotes(w.h.db)
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const START = { app: "meal-prep", path: "/freezer" }
const OTHER = { app: "meal-prep", path: "/fridge" }

const ask = (cookie: string | undefined, method: string, url: string, body?: unknown): Promise<BoardReply> =>
  w.h.request(method, url, { cookie, body, headers: { "sec-fetch-site": "same-origin" } })

async function make(cookie: string): Promise<string> {
  const made = await ask(cookie, "POST", "/api/human-notes", {})
  expect(made.status, made.text).toBe(201)
  return made.body.note.id
}

const press = (cookie: string | undefined, id: string, start: unknown = START): Promise<BoardReply> =>
  ask(cookie, "PUT", `/api/human-notes/${id}/app-starts`, start)

async function pressed(cookie: string, id: string, start: unknown = START): Promise<void> {
  const reply = await press(cookie, id, start)
  expect([reply.status, reply.text]).toEqual([204, ""])
}

async function startsOf(cookie: string, id: string): Promise<unknown> {
  const read = await ask(cookie, "GET", `/api/human-notes/${id}`)
  expect(read.status, read.text).toBe(200)
  return read.body.appStarts
}

const kept = (id: string): number =>
  w.h.db.prepare("SELECT count(*) FROM human_note_app_starts WHERE note_id = ?").pluck().get(id) as number

const done = async (reply: Promise<BoardReply>): Promise<void> => {
  const answered = await reply
  expect(answered.status, answered.text).toBeLessThan(300)
}

const shareWith = (cookie: string, id: string, person: Owner, role = "read"): Promise<void> =>
  done(ask(cookie, "PUT", `/api/human-notes/${id}/people/${person.id}`, { role }))

describe("pressing Start", () => {
  it("is kept once for its app and path, and told in the note's details to whoever pressed alone", async () => {
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, w.eve, "edit")
    expect(await startsOf(w.op.cookie, id)).toEqual([])
    await pressed(w.op.cookie, id)
    await pressed(w.op.cookie, id)
    await pressed(w.op.cookie, id, OTHER)
    expect(await startsOf(w.op.cookie, id)).toEqual([START, OTHER])
    expect(kept(id)).toBe(2)
    // Shared with them: theirs to read, and nothing of the owner's presses.
    expect(await startsOf(w.eve.cookie, id)).toEqual([])
    await pressed(w.eve.cookie, id, OTHER)
    expect(await startsOf(w.eve.cookie, id)).toEqual([OTHER])
    expect(await startsOf(w.op.cookie, id)).toEqual([START, OTHER])
  })

  it("changes nothing in the note and tells nobody", async () => {
    const id = await make(w.op.cookie)
    const before = (await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).body
    const heard = w.h.broadcasts.length
    await pressed(w.op.cookie, id)
    expect(w.h.broadcasts.slice(heard)).toEqual([])
    expect((await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).body).toEqual({ ...before, appStarts: [START] })
  })

  it("is for a plain app at a plain path below its first page", async () => {
    const id = await make(w.op.cookie)
    const wrong = [
      {}, { app: "meal-prep" }, { path: "/freezer" }, { app: "meal-prep", path: "/" }, { app: "Meal", path: "/a" },
      { app: "meal-prep", path: "freezer" }, { app: "meal-prep", path: "/.." }, { app: "meal-prep", path: "/a?b" },
      { app: "meal-prep", path: 7 }, { app: ["meal-prep"], path: "/a" }, [START], "meal-prep",
    ]
    for (const body of wrong) expect((await press(w.op.cookie, id, body)).status, JSON.stringify(body)).toBe(400)
    expect(kept(id)).toBe(0)
  })

  it("answers whoever may not read the note as for one that is not there", async () => {
    const id = await make(w.eve.cookie)
    const answer = (reply: BoardReply): unknown => [reply.status, reply.text]
    for (const body of [START, { app: "Meal" }]) {
      const real = await press(w.op.cookie, id, body)
      expect(answer(real)).toEqual(answer(await press(w.op.cookie, "n999999999999999", body)))
      expect(real.status).toBe(404)
    }
    expect(kept(id)).toBe(0)
  })

  it("is refused to every kind of chat, an app's server and frame, the remote connector and the gateway's token", async () => {
    const id = await make(w.op.cookie)
    const identity = await import("../../../mcp/identity.js")
    const auth = await import("../../../gateway/auth.js")
    const { createSession } = await import("../../../sessions/registry.js")
    const { REMOTE_MCP_SESSION_SOURCE } = await import("../../../sessions/remote-mcp-session.js")
    const chat = (source: string): Record<string, string> => {
      const session = createSession({ engine: "claude", source, sourceRef: `${source}:starts`, employee: "aide" } as never).id
      return {
        cookie: w.op.cookie, [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: session,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session),
      }
    }
    const sources = ["web", "cron", "hook", "slack", "telegram", "discord", "whatsapp", "calendar", "app", REMOTE_MCP_SESSION_SOURCE]
    const callers: Record<string, { headers: Record<string, string>; bearer?: boolean }> = {
      ...Object.fromEntries(sources.map((source) => [`a ${source} chat`, { headers: chat(source) }])),
      "the gateway's token": { headers: {}, bearer: true },
      "the gateway acting for somebody": { headers: { [auth.ACT_AS_HEADER]: w.op.id }, bearer: true },
      "an app's server, with no cookie": { headers: {} },
      "an app's frame, a page of no origin": { headers: { cookie: w.op.cookie, origin: "null", "sec-fetch-site": "cross-site" } },
      "a frame a browser says nothing of": { headers: { cookie: w.op.cookie, origin: "null" } },
    }
    for (const [caller, { headers, bearer }] of Object.entries(callers)) {
      const reply = await w.h.request("PUT", `/api/human-notes/${id}/app-starts`, { headers, bearer, body: START })
      expect(reply.status, `${caller}: ${reply.text}`).not.toBe(204)
    }
    expect(kept(id)).toBe(0)
  })

  it("is not a board member's, who is told of none", async () => {
    const id = await make(w.op.cookie)
    await done(ask(w.op.cookie, "PUT", `/api/human-notes/${id}/people/${w.mo.userId}`, { role: "edit" }))
    expect((await press(w.mo.cookie, id)).status).toBe(403)
    expect(await startsOf(w.mo.cookie, id)).toEqual([])
    expect(kept(id)).toBe(0)
  })

  it("keeps the newest 200 of one person in one note", async () => {
    const id = await make(w.op.cookie)
    const at = (n: number) => new Date(Date.now() - 1_000_000 + n).toISOString()
    for (let n = 0; n < rows.APP_STARTS_KEPT; n++) rows.keepAppStart(w.h.db, id, w.op.slot, { app: "meal-prep", path: `/${n}` }, at(n))
    rows.keepAppStart(w.h.db, id, w.eve.slot, START, at(0))
    await pressed(w.op.cookie, id)
    const paths = (w.h.db.prepare("SELECT path FROM human_note_app_starts WHERE note_id = ? AND person = ?").pluck().all(id, w.op.slot)) as string[]
    expect(paths).toHaveLength(rows.APP_STARTS_KEPT)
    expect(paths).toContain(START.path)
    expect(paths).not.toContain("/0")
    expect(kept(id)).toBe(rows.APP_STARTS_KEPT + 1)
  })

  it("leaves no row where access is taken back while it is on its way", async () => {
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, w.eve)
    const url = `/api/human-notes/${id}/app-starts`
    const reading = w.h.bodyReadStarted(url)
    const sent = press(w.eve.cookie, id)
    await reading
    rows.removePerson(w.h.db, id, w.eve.slot)
    expect((await sent).status).toBe(404)
    expect(kept(id)).toBe(0)
  })

  it("is not taken with the note into a copy of it", async () => {
    const id = await make(w.op.cookie)
    await pressed(w.op.cookie, id)
    const copied = await ask(w.op.cookie, "POST", `/api/human-notes/${id}/copy`)
    expect(copied.status, copied.text).toBe(201)
    expect(await startsOf(w.op.cookie, copied.body.note.id)).toEqual([])
    expect(kept(copied.body.note.id)).toBe(0)
  })
})

describe("a note that was taken from somebody and given back", () => {
  it("waits again once it was deleted and restored, for its owner and whoever has it", async () => {
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, w.eve)
    await pressed(w.op.cookie, id)
    await pressed(w.eve.cookie, id)
    await done(ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`))
    expect(kept(id)).toBe(0)
    expect((await press(w.op.cookie, id)).status).toBe(409)
    await done(ask(w.op.cookie, "POST", `/api/human-notes/${id}/restore`))
    expect(await startsOf(w.op.cookie, id)).toEqual([])
    expect(await startsOf(w.eve.cookie, id)).toEqual([])
    await pressed(w.eve.cookie, id)
    expect(await startsOf(w.eve.cookie, id)).toEqual([START])
  })

  it("waits again once a share was taken back and given again, whether or not the press was cleared", async () => {
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, w.eve)
    await pressed(w.eve.cookie, id)
    await done(ask(w.op.cookie, "DELETE", `/api/human-notes/${id}/people/${w.eve.id}`))
    expect(kept(id)).toBe(0)
    await shareWith(w.op.cookie, id, w.eve)
    expect(await startsOf(w.eve.cookie, id)).toEqual([])

    // A press from before they last came to have it is read as none, however it came to be left.
    rows.keepAppStart(w.h.db, id, w.eve.slot, START, new Date(Date.now() - 60_000).toISOString())
    expect(await startsOf(w.eve.cookie, id)).toEqual([])
  })

  it("keeps the press of a disabled account that is enabled again, in its own notes and those shared with it", async () => {
    const kim = await owners.makeOwner(w.h, "kim@example.test")
    const own = await make(kim.cookie)
    const shared = await make(w.op.cookie)
    await shareWith(w.op.cookie, shared, kim)
    await pressed(kim.cookie, own)
    await pressed(kim.cookie, shared)
    for (const status of ["disabled", "active"]) await done(w.h.operator("PATCH", `/api/people/${kim.id}`, { status }))
    const again = await owners.signIn(w.h, kim)
    expect(await startsOf(again, own)).toEqual([START])
    expect(await startsOf(again, shared)).toEqual([START])
  })

  it("gives a new account nothing of one that was removed", async () => {
    const sam = await owners.makeOwner(w.h, "sam@example.test")
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, sam)
    await pressed(sam.cookie, id)
    await done(w.h.operator("DELETE", `/api/people/${sam.id}`))
    const back = await owners.makeOwner(w.h, "sam@example.test")
    await shareWith(w.op.cookie, id, back)
    expect(await startsOf(back.cookie, id)).toEqual([])
  })
})

describe("the operator's notes", () => {
  const ROUTE = "/api/calendar/operator-account"
  const choose = (as: Owner, accountId: string | null): Promise<void> =>
    done(owners.asOwner(w.h, as, "PATCH", ROUTE, { accountId, ...(accountId ? { confirm: true } : { share: true }) }))
  /** A later millisecond than whatever came before. */
  const moment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

  it("waits again after a hand-over and back, a recovery and an unset", async () => {
    const id = await make(w.op.cookie)
    await pressed(w.op.cookie, id)
    expect(await startsOf(w.op.cookie, id)).toEqual([START])

    await moment()
    await choose(w.op, w.eve.id)
    expect((await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).status).toBe(404)
    expect(await startsOf(w.eve.cookie, id)).toEqual([])
    await choose(w.eve, w.op.id)
    expect(await startsOf(w.op.cookie, id)).toEqual([])

    await pressed(w.op.cookie, id)
    await moment()
    const { recoverOperatorAccount } = await import("../../../calendar/operator-recovery.js")
    for (const owner of [w.eve, w.op]) recoverOperatorAccount(w.h.db, owner.email, { authRequired: true, takePlace: true })
    expect(await startsOf(w.op.cookie, id)).toEqual([])

    await pressed(w.op.cookie, id)
    await moment()
    await choose(w.op, null)
    expect(await startsOf(w.op.cookie, id)).toEqual([])
    await choose(w.op, w.op.id)
  })

  it("keeps one owner's press from another while nobody is confirmed, and waits again after a change of role", async () => {
    const id = await make(w.op.cookie)
    await choose(w.op, null)
    await moment()
    await pressed(w.op.cookie, id)
    await pressed(w.eve.cookie, id, OTHER)
    expect(await startsOf(w.op.cookie, id)).toEqual([START])
    expect(await startsOf(w.eve.cookie, id)).toEqual([OTHER])

    await moment()
    for (const instanceRole of ["member", "owner"]) await done(w.h.operator("PATCH", `/api/people/${w.eve.id}`, { instanceRole }))
    w.eve.cookie = await owners.signIn(w.h, w.eve)
    expect(await startsOf(w.eve.cookie, id)).toEqual([])
    expect(await startsOf(w.op.cookie, id)).toEqual([START])
    await choose(w.op, w.op.id)
  })

  it("keeps what paired browsers pressed to the time nobody has been confirmed since", async () => {
    const id = await make(w.op.cookie)
    await choose(w.op, null)
    const paired = await owners.pairBrowser(w.h)
    const second = await owners.pairBrowser(w.h, "Another")
    await moment()
    await pressed(paired, id)
    expect(await startsOf(second, id)).toEqual([START])
    expect(await startsOf(w.op.cookie, id)).toEqual([])
    await moment()
    await choose(w.op, w.op.id)
    expect((await ask(paired, "GET", `/api/human-notes/${id}`)).status).toBe(404)
    await moment()
    await choose(w.op, null)
    expect(await startsOf(paired, id)).toEqual([])
  })

  it("keeps the press of an owner it is shared with as well, who comes to stand for the operator", async () => {
    await choose(w.op, w.op.id)
    const id = await make(w.op.cookie)
    await shareWith(w.op.cookie, id, w.eve)
    await moment()
    await pressed(w.eve.cookie, id)
    await moment()
    await choose(w.op, w.eve.id)
    expect(await startsOf(w.eve.cookie, id)).toEqual([START])
    await choose(w.eve, w.op.id)
  })
})
