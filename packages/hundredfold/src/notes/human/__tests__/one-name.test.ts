import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { StartHelper } from "../helper-host.js"
import type { Person, SocketWorld } from "./socket-world.js"

/**
 * One person has one name wherever Notes names them (specs/025-notes-canvas). The operator's account, once confirmed, goes
 * by its own name and not the configured one, whether a row has them as `@operator` or as their account. Asked on a real
 * gateway with the notes helper run in the test's process.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-one-name-"))

const helper = vi.hoisted(() => ({ start: undefined as undefined | StartHelper }))
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}))

/** What the gateway is configured to call the operator (socket-world.ts). */
const CONFIGURED = "Olive"
const OWN = "Marigold Quist"

let w: SocketWorld
let blocks: typeof import("./live-world.js")
/** The operator's note, shared with the member; and the member's, one the operator is picked for and one they are on. */
const notes = { ops: "", mos: "", given: "" }

const rename = (who: Person, name: string): void => void w.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(name, who.id)

const get = async (who: Person, url: string): Promise<any> => {
  const answered = await w.request(who, "GET", url)
  expect(answered.status, `${url} ${JSON.stringify(answered.body)}`).toBe(200)
  return answered.body
}

const noteAt = (id: string, rest = ""): string => `/api/human-notes/${id}${rest}`

/** The operator's name in every place the member is told it. */
async function toldTheMember(): Promise<Record<string, unknown>> {
  const row = (notesList: any[]) => notesList.find((one) => one.id === notes.ops).owner.name
  const note = await get(w.mo, noteAt(notes.ops))
  const page = await w.open(w.mo, notes.ops)
  const theirs = await w.open(w.op, notes.ops)
  await page.until(() => page.notices("here").some((one: any) => one.people.length === 2))
  const here = (page.notices("here").at(-1) as any).people.find((one: any) => one.who.id === w.op.slot).who.name
  w.closePages()
  theirs.close()
  return {
    list: row((await get(w.mo, "/api/human-notes")).notes),
    searched: row((await get(w.mo, "/api/human-notes?q=Seed")).notes),
    line: note.audience.owner.name,
    stopped: note.stopped.map((one: any) => one.by),
    history: [...new Set((await get(w.mo, noteAt(notes.ops, "/changes"))).changes.map((one: any) => one.by))],
    presence: here,
    picker: (await get(w.mo, noteAt(notes.mos, "/people"))).others.find((one: any) => one.id === w.op.id)?.name,
    row: (await get(w.mo, noteAt(notes.given, "/people"))).people.find((one: any) => one.id === w.op.id)?.name,
  }
}

/** And in every place the operator is told it themselves. */
async function toldTheOperator(): Promise<Record<string, unknown>> {
  const note = await get(w.op, noteAt(notes.ops))
  return {
    line: note.audience.owner.name,
    stopped: note.stopped.map((one: any) => one.by),
    history: [...new Set((await get(w.op, noteAt(notes.ops, "/changes"))).changes.map((one: any) => one.by))],
  }
}

const everywhere = (name: string) => ({
  member: { list: name, searched: name, line: name, stopped: [name], history: [name], presence: name, picker: name, row: name },
  operator: { line: name, stopped: [name], history: [name] },
})

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess()
  blocks = await import("./live-world.js")
  w = await (await import("./socket-world.js")).startSocketWorld()
  rename(w.op, OWN)
  notes.ops = await w.make(w.op, "Seed order")
  notes.mos = await w.make(w.mo, "Bed plan")
  notes.given = await w.make(w.mo, "Tool shed")
  w.share(notes.given, w.op, "read")
  const shared = await w.request(w.op, "PUT", noteAt(notes.ops, `/people/${w.mo.id}`), { role: "edit" })
  expect(shared.status, JSON.stringify(shared.body)).toBe(200)
  const page = await w.open(w.op, notes.ops)
  page.type((doc) => {
    const paragraph = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:paragraph")!
    const words = paragraph.get("prop:text") as Y.Text
    words.insert(words.length, "Broad beans first")
  })
  await vi.waitFor(async () => expect((await get(w.op, noteAt(notes.ops, "/changes"))).changes.length).toBeGreaterThan(0), { timeout: 30_000 })
  w.closePages()
  const stopped = await w.request(w.op, "PUT", noteAt(notes.ops, "/stops/alice"))
  expect(stopped.status, JSON.stringify(stopped.body)).toBe(200)
}, 120_000)

afterAll(async () => { await w?.stopGateway() }, 60_000)

describe("the operator's name in Notes", () => {
  it("is the confirmed account's own wherever a member or the operator is told it", async () => {
    const member = await toldTheMember()
    const operator = await toldTheOperator()
    expect({ member, operator }).toEqual(everywhere(OWN))
  }, 60_000)

  it("follows a new name of the account's, on old changes too, and is the configured one where it has none", async () => {
    rename(w.op, "Marigold Vance")
    expect((await toldTheOperator()).history).toEqual(["Marigold Vance"])
    rename(w.op, "olive@example.test")
    const member = await toldTheMember()
    const operator = await toldTheOperator()
    expect({ member, operator }).toEqual(everywhere(CONFIGURED))
  }, 60_000)

  it("stays the configured one for `@operator` until an account is confirmed, and each account keeps its own", async () => {
    rename(w.op, OWN)
    w.db.prepare("DELETE FROM calendar_operator_account").run()
    const told = await toldTheMember()
    // The note is `@operator`'s; what was typed and stopped is by the account.
    expect([told.list, told.history, told.stopped]).toEqual([CONFIGURED, [OWN], [OWN]])
  }, 60_000)
})
