import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Audience } from "../access.js"
import type { AccessWorld, NoteOpts } from "./access-world.js"

/**
 * T037 (specs/025-notes-canvas, FR-035): the line that says who can read and edit a note is told from the rules that
 * enforce it. Each kind of note is asked of `noteAccess` as every person and as their chats, and the answer is held to it
 * both ways: nobody who can open the note is missing, and nobody is named who cannot.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-audience-"))

const OPERATOR = "@operator"
/** What the operator is called here. */
const NAME = "the-operator"

let w: AccessWorld
let world: typeof import("./access-world.js")
let owners: typeof import("../../../accounts/__tests__/operator-world.js")
let access: typeof import("../access.js")
let operator: typeof import("../../../calendar/operator-mode.js")
let slots: typeof import("../../../calendar/privacy/readable.js")
let users: typeof import("../../../accounts/users.js")
let chat: (employee: string, person: string | undefined) => string
/** Every account there is, by the name it goes under. */
let accounts: Array<{ name: string; id: string }>

beforeAll(async () => {
  world = await import("./access-world.js")
  w = await world.startAccessWorld()
  owners = await import("../../../accounts/__tests__/operator-world.js")
  access = await import("../access.js")
  slots = await import("../../../calendar/privacy/readable.js")
  users = await import("../../../accounts/users.js")
  operator = await import("../../../calendar/operator-mode.js")
  const registry = await import("../../../sessions/registry.js")
  const requesters = await import("../../../calendar/privacy/requesters.js")
  const people = await import("../../../calendar/privacy/session-people.js")
  await world.writeEmployee("garden", "gil")
  chat = (employee, person) => {
    const behind = [person ?? "nobody"]
    const ref = `audience:${Math.random()}`
    const id = registry.createSession({
      engine: "claude", source: person ? "web" : "cron", sourceRef: ref, sessionKey: ref, employee,
      people: behind, noteBehind: people.asNoteBehind(behind),
    } as Parameters<typeof registry.createSession>[0]).id
    if (person) requesters.recordRequester(w.h.db, id, { person, source: "started", scopeBoard: null })
    return id
  }
  const nina = await w.h.join("nina@example.test", "collaborator", undefined, "Nina Moss")
  accounts = [w.op.id, w.eve.id, w.mo.userId, nina.userId].map((id) => ({ id, name: users.getUserById(w.h.db, id)!.displayName }))
}, 120_000)
afterAll(async () => { await w?.h.close() })

const slotsOf = (id: string): string[] => slots.personSlots(w.h.db, id)
const person = (held: readonly string[], noteId: string) => access.noteAccess(w.h.db, { kind: "person", slots: held }, noteId)
const ofChat = (employee: string, slot: string | undefined, noteId: string) =>
  access.noteAccess(w.h.db, { kind: "session", sessionId: chat(employee, slot), employee: null }, noteId)
const told = (asker: readonly string[], noteId: string): Audience => access.audienceOf(w.h.db, asker, noteId, NAME, () => undefined)!
const names = (said: Audience): string[] => [...said.owner ? [said.owner.name] : [], ...said.operators ?? []]

/** Holds the answer given to one reader to what `noteAccess` says of everybody. */
function holds(asker: { id: string; name: string }, noteId: string, opts: NoteOpts): void {
  const said = told(slotsOf(asker.id), noteId)
  const can = accounts.map((one) => ({ ...one, access: person(slotsOf(one.id), noteId) })).filter((one) => one.access !== "none")
  const label = `${JSON.stringify(opts)} asked by ${asker.name}: ${JSON.stringify(said)}`

  expect(said.people.map((one) => `${one.name} ${one.role}${one.you ? " you" : ""}`).sort(), label).toEqual(
    can.filter((one) => one.access !== "owner").map((one) => `${one.name} ${one.access}${one.id === asker.id ? " you" : ""}`).sort())
  const owning = can.filter((one) => one.access === "owner")
  expect(said.owner !== null, label).toBe(owning.length > 0)
  expect(said.owner?.you ?? false, label).toBe(owning.some((one) => one.id === asker.id))
  // Several owners are each named once, by their accounts. One alone may go by what the operator is called here.
  if (owning.length > 1) expect(names(said).sort(), label).toEqual(owning.map((one) => one.name).sort())
  else expect(said.operators, label).toBeUndefined()

  // What the company's agents have, and what an agent working for each person has.
  const unattended = ofChat("alice", undefined, noteId)
  expect(unattended, label).toBe(said.agents === "theirs" ? "none" : said.agents)
  for (const one of accounts) {
    const theirs = ofChat("alice", `user:${one.id}`, noteId)
    const held = can.find((other) => other.id === one.id)
    // Somebody else's words behind a chat keep it from an open note, so a chat of one who cannot open it has nothing. Until
    // the operator's account is confirmed every instance owner is one writer to the agents' rules, and has what they have.
    const asOne = said.agents !== "theirs" && !operator.operatorMode(w.h.db).closed && slotsOf(one.id).includes(OPERATOR)
    const own = held === undefined ? (asOne ? said.agents : "none") : opts.locked ? "read" : held.access === "owner" ? "edit" : held.access
    expect(theirs, `${label}, a chat of ${one.name}`).toBe(own)
  }

  const sealed = ofChat("sealer", undefined, noteId)
  expect(sealed, label).toBe(said.departments ? said.agents : "none")
}

function kinds(): NoteOpts[] {
  const eve = w.eve.slot
  const mo = w.moSlot
  const nina = `user:${accounts[3]!.id}`
  return [
    {},
    { open: true },
    { open: true, locked: true },
    { locked: true },
    { open: true, departments: ["sealed"] },
    { open: true, locked: true, departments: ["sealed"] },
    { departments: ["sealed"] },
    { read: [mo] },
    { open: true, edit: [mo], read: [eve] },
    { locked: true, edit: [mo] },
    { owner: mo },
    { owner: mo, open: true, departments: ["sealed"] },
    { owner: mo, read: [OPERATOR] },
    { owner: mo, edit: [OPERATOR], read: [eve] },
    { owner: mo, locked: true, edit: [eve] },
    { owner: eve, open: true, read: [mo] },
    { owner: null, open: true, read: [mo] },
    { open: true, departments: ["garden"] },
    { deleted: true, open: true, read: [mo] },
    { read: [mo, nina] },
  ]
}

function everyKind(): void {
  for (const opts of kinds()) {
    const noteId = world.makeNote(w.h, opts)
    if (opts.deleted) {
      expect(access.audienceOf(w.h.db, slotsOf(w.op.id), noteId, NAME, () => undefined), JSON.stringify(opts)).toBeUndefined()
      expect(ofChat("alice", undefined, noteId)).toBe("none")
      continue
    }
    const readers = accounts.filter((one) => person(slotsOf(one.id), noteId) !== "none")
    for (const reader of readers) holds(reader, noteId, opts)
    expect(readers.length, JSON.stringify(opts)).toBeGreaterThan(0)
  }
}

describe("who can open a note", () => {
  it("is what noteAccess answers, for every kind of note", () => everyKind(), 60_000)

  it("is so too before the operator's account is confirmed, with the other owners named", async () => {
    owners.forgetChoice(w.h)
    try {
      everyKind()
      const note = world.makeNote(w.h, { open: true, read: [w.moSlot] })
      const [olive, eve] = [accounts[0]!.name, accounts[1]!.name]
      expect(told(slotsOf(w.op.id), note)).toMatchObject({ owner: { name: olive, you: true }, operators: [eve] })
      expect(told(slotsOf(w.eve.id), note)).toMatchObject({ owner: { name: eve, you: true }, operators: [olive] })
      // A board member is told each owner once and neither as themselves.
      const member = told(slotsOf(w.mo.userId), note)
      expect([member.owner, member.operators]).toEqual([{ name: olive }, [eve]])
      // An app signed in to no account is itself, and the owners are named as accounts.
      expect(told([OPERATOR], note)).toMatchObject({ owner: { name: NAME, you: true }, accounts: [olive, eve] })
    } finally {
      expect((await owners.confirm(w.h, w.op)).status).toBe(200)
    }
  }, 60_000)

  it("leaves out a department that is not closed, whose agents are the company's", () => {
    const note = world.makeNote(w.h, { open: true, departments: ["garden"] })
    expect(told(slotsOf(w.op.id), note).departments).toBeUndefined()
  })

  it("leaves out a disabled account, whatever was shared with it", () => {
    const note = world.makeNote(w.h, { read: [w.moSlot] })
    const theirs = world.makeNote(w.h, { owner: w.moSlot, edit: [OPERATOR] })
    expect(told(slotsOf(w.op.id), note).people).toHaveLength(1)
    users.updateUser(w.h.db, w.mo.userId, { status: "disabled" })
    try {
      expect(told(slotsOf(w.op.id), note).people).toEqual([])
      expect(told(slotsOf(w.op.id), theirs).owner).toBeNull()
    } finally {
      users.updateUser(w.h.db, w.mo.userId, { status: "active" })
    }
  })

  it("names a department only to an instance owner, and gives anybody else the count", () => {
    const note = world.makeNote(w.h, { open: true, departments: ["sealed"], read: [w.moSlot] })
    expect(told(slotsOf(w.op.id), note).departments).toEqual({ count: 1, names: ["sealed"] })
    expect(told(slotsOf(w.eve.id), world.makeNote(w.h, { owner: w.eve.slot, open: true, departments: ["sealed"] })).departments?.names).toEqual(["sealed"])
    const member = told(slotsOf(w.mo.userId), note)
    expect(member.departments).toEqual({ count: 1 })
    expect(JSON.stringify(member)).not.toContain("sealed")
  })

  type Get = (cookie: string | undefined, noteId?: string) => Promise<Audience>
  /** What a browser sends of a request its own page makes, which is what counts with sign-in off. */
  const FROM_THE_APP = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }

  /** One owner account and the operator's account not confirmed; what the route tells somebody, of an open note. */
  async function beforeConfirming(run: (get: Get) => Promise<void>): Promise<void> {
    users.updateUser(w.h.db, w.eve.id, { status: "disabled" })
    owners.forgetChoice(w.h)
    try {
      const open = world.makeNote(w.h, { open: true })
      await run(async (cookie, noteId = open) =>
        (await w.h.request("GET", `/api/human-notes/${noteId}`, { cookie, headers: FROM_THE_APP })).body.audience as Audience)
    } finally {
      users.updateUser(w.h.db, w.eve.id, { status: "active" })
      expect((await owners.confirm(w.h, w.op)).status).toBe(200)
    }
  }

  it("tells an owner account of a browser paired without an account, only where there is one", async () => {
    await beforeConfirming(async (get) => {
      expect((await get(w.op.cookie)).noAccount).toBeUndefined()
      await owners.pairBrowser(w.h)
      expect(await get(w.op.cookie)).toMatchObject({ owner: { you: true }, noAccount: "edit" })
    })
  })

  it("names the owner accounts to a browser signed in to none, and says none of them is it", async () => {
    await beforeConfirming(async (get) => {
      const said = await get(await owners.pairBrowser(w.h))
      expect(said).toMatchObject({ owner: { you: true }, accounts: [accounts[0]!.name] })
      expect(said.owner?.name).not.toBe(accounts[0]!.name)
      expect(said.noAccount).toBeUndefined()
    })
  })

  it("tells a note's own owner of a paired browser only where it can open the note", async () => {
    await beforeConfirming(async (get) => {
      await owners.pairBrowser(w.h)
      const shared = world.makeNote(w.h, { owner: w.moSlot, read: [OPERATOR] })
      expect((await get(w.mo.cookie, shared)).noAccount).toBe("read")
      expect((await get(w.mo.cookie, world.makeNote(w.h, { owner: w.moSlot }))).noAccount).toBeUndefined()
    })
  })

  it("says no account is a reader signed in to none, of somebody else's note shared with the operator", async () => {
    await beforeConfirming(async (get) => {
      const said = await get(await owners.pairBrowser(w.h), world.makeNote(w.h, { owner: w.moSlot, read: [OPERATOR] }))
      expect(said.owner?.you).toBeUndefined()
      expect(said.people.find((one) => one.name === accounts[0]!.name)).toEqual({ name: accounts[0]!.name, role: "read" })
      expect(said.people.filter((one) => one.you)).toEqual([{ name: expect.any(String), role: "read", you: true }])
    })
  })

  it("tells nobody of a paired browser who has no owner's hand on the note", async () => {
    await beforeConfirming(async (get) => {
      await owners.pairBrowser(w.h)
      expect((await get(w.mo.cookie, world.makeNote(w.h, { read: [w.moSlot] }))).noAccount).toBeUndefined()
    })
  })

  it("only reads the store of sessions when a note is read", async () => {
    await beforeConfirming(async (get) => {
      await owners.pairBrowser(w.h)
      const file = path.join(w.h.home, "auth-devices.json")
      const stored = JSON.parse(fs.readFileSync(file, "utf-8")) as { devices: Array<Record<string, unknown>> }
      // An old automated browser, which listing the sessions would remove.
      stored.devices.push({ ...stored.devices.at(-1), id: "old-automation", userAgent: "HeadlessChrome", lastSeenAt: "2020-01-01T00:00:00.000Z" })
      fs.writeFileSync(file, JSON.stringify(stored))
      expect((await get(w.op.cookie)).noAccount).toBe("edit")
      expect(fs.readFileSync(file, "utf-8")).toBe(JSON.stringify(stored))
    })
  })

  it("says that sign-in is off, where it is, to everybody it tells of others", async () => {
    await beforeConfirming(async (get) => {
      const was = { ...w.h.gateway }
      Object.assign(w.h.gateway, { host: "127.0.0.1", authRequired: false })
      try {
        expect(await get(w.op.cookie)).toMatchObject({ noAccount: "edit", signInOff: true })
        expect(await get(undefined)).toMatchObject({ accounts: [accounts[0]!.name], noAccount: "edit", signInOff: true })
      } finally {
        delete w.h.gateway.authRequired
        Object.assign(w.h.gateway, was)
      }
    })
  })

  it("says nothing of a paired browser once the operator's account is confirmed", async () => {
    await owners.pairBrowser(w.h)
    const reply = await w.h.request("GET", `/api/human-notes/${world.makeNote(w.h)}`, { cookie: w.op.cookie, headers: { "sec-fetch-site": "same-origin" } })
    expect(reply.body.audience).toMatchObject({ owner: { you: true } })
    expect(reply.body.audience.noAccount).toBeUndefined()
  })

  it("comes with the note to whoever may read it, by the route", async () => {
    const note = world.makeNote(w.h, { read: [w.moSlot] })
    const get = (cookie: string) => w.h.request("GET", `/api/human-notes/${note}`, { cookie, headers: { "sec-fetch-site": "same-origin" } })
    const shared = await get(w.mo.cookie)
    expect(shared.status, shared.text).toBe(200)
    expect(shared.body.audience).toMatchObject({ owner: { name: expect.any(String) }, people: [{ role: "read", you: true }], agents: "theirs" })
    expect(shared.body.audience.owner.you).toBeUndefined()
    expect(JSON.stringify(shared.body.audience)).not.toContain(w.op.id)
    expect((await get(w.eve.cookie)).status).toBe(404)
  })
})
