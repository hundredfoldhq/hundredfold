/** The notes helper as the process it is: its limits, what it is given to run with, and what is in it. */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { logger } from "../../../shared/logger.js"
import { forkHelper, HelperHost } from "../helper-host.js"
import type { ToHelper } from "../helper-protocol.js"
import { createLiveNotes, type LiveNote, type LiveNotes, type NamedRead } from "../live.js"
import { addNoteRow, PERSON, yes } from "./live-world.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "../../../..")
const HEAP_MB = 96
const CPU_MS = 1_000

let folder: string
let child: string
let db: ReturnType<typeof initDb>

const bundle = (entry: string, outfile: string) => build({
  entryPoints: [entry], outfile, bundle: true, format: "esm", platform: "node", packages: "external", logLevel: "error",
  metafile: true,
})

beforeAll(async () => {
  // Inside the package, so that the bundle finds what it leaves outside.
  folder = path.join(ROOT, "node_modules/.cache", `notes-helper-${process.pid}-${Date.now()}`)
  child = path.join(folder, "child.mjs")
  await bundle(path.join(HERE, "helper-child.ts"), child)
  db = initDb()
}, 60_000)

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true })
  __closeDbForTest()
})

async function withHelper(work: (live: LiveNotes, open: () => LiveNote) => Promise<void>): Promise<void> {
  const live = createLiveNotes(db, { helper: forkHelper(child, HEAP_MB, CPU_MS) })
  try {
    await work(live, () => live.open(addNoteRow(db)))
  } finally {
    await live.close()
  }
}

const named = <T>(name: string): NamedRead<T> => ({ name })
const copy = (note: LiveNote) => note.read(PERSON, named<Uint8Array>("copy"), yes)

const MOVED = 15_000

describe("the helper as a process", () => {
  it.each([
    ["more processor time than one message may", "spin"],
    ["more memory than it has", "hog"],
  ])("is ended when it takes %s, and the next one goes on", async (_, work) => {
    await withHelper(async (_live, open) => {
      const [bad, good] = [open(), open()]
      await expect(copy(good)).resolves.toHaveProperty("result")
      await expect(bad.read(PERSON, named(work), yes)).resolves.toEqual({ refused: "busy" })
      await expect(copy(good)).resolves.toHaveProperty("result")
    })
  }, 60_000)

  it("refuses for good code's write that takes all its processor time", async () => {
    await withHelper(async (_live, open) => {
      await expect(open().write(PERSON, { name: "spin" } as never, yes)).resolves.toEqual({ refused: "large" })
    })
  }, 60_000)

  // Something else stopping it is nobody's doing, and the write is to be made again. A fault of its own is the write's.
  it.skipIf(process.platform === "win32").each([
    ["SIGTERM", "busy"], ["SIGINT", "busy"], ["SIGHUP", "busy"], ["SIGABRT", "large"],
  ])("ended by %s at a write, answers it as %s", async (signal, refused) => {
    await withHelper(async (_live, open) => {
      const write = { name: "signalled", data: signal } as never
      await expect(open().write(PERSON, write, yes)).resolves.toEqual({ refused })
    })
  }, 60_000)

  it("does not hold up a stop while it is held", async () => {
    // Allowed far more processor time than the test takes, so that only the stop ends it.
    const live = createLiveNotes(db, { helper: forkHelper(child, HEAP_MB, 60_000) })
    const note = live.open(addNoteRow(db))
    await expect(copy(note)).resolves.toHaveProperty("result")
    const held = note.read(PERSON, named("spin"), yes)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const began = Date.now()
    await live.close()
    // What the gateway gives its whole stop.
    expect(Date.now() - began).toBeLessThan(5_000)
    await expect(held).resolves.toEqual({ refused: "busy" })
  }, 60_000)

  it("is not ended at one note while the long answer about the note before is still on its way", async () => {
    const warn = vi.spyOn(logger, "warn")
    onTestFinished(() => warn.mockRestore())
    let good = ""
    await withHelper(async (_live, open) => {
      const [sound, bad] = [open(), open()]
      good = sound.id
      await expect(copy(sound)).resolves.toHaveProperty("result")
      await expect(copy(bad)).resolves.toHaveProperty("result")
      const answers = [sound.read(PERSON, named("long"), yes), bad.read(PERSON, named("spin"), yes)]
      await expect(answers[0]).resolves.toHaveProperty("result")
      await expect(answers[1]).resolves.toEqual({ refused: "busy" })
    })
    expect(warn.mock.calls.filter(([line]) => String(line).includes(`ended at note ${good}`))).toEqual([])
  }, 60_000)

  it("takes back a move of many blocks", async () => {
    const ids = Array.from({ length: MOVED }, (_, i) => `b${i}`)
    const server = new Y.Doc()
    const blocks = server.getMap<Y.Map<unknown>>("blocks")
    const block = (id: string, flavour: string, children: string[] = [], words?: string) => {
      const text = words === undefined ? [] : [["prop:type", "text"], ["prop:text", new Y.Text(words)]] as const
      blocks.set(id, new Y.Map<unknown>([
        ["sys:id", id], ["sys:flavour", `affine:${flavour}`], ["sys:version", 1],
        ["sys:children", Y.Array.from(children)], ...text,
      ]))
    }
    server.transact(() => {
      for (const id of ids) block(id, "paragraph", [], "words")
      block("from", "note", ids)
      block("to", "note")
      block("page", "page", ["from", "to"])
    })
    const page = new Y.Doc()
    Y.applyUpdate(page, Y.encodeStateAsUpdate(server))
    let update!: Uint8Array
    page.on("update", (made: Uint8Array) => void (update = made))
    const childrenOf = (id: string) => page.getMap<Y.Map<unknown>>("blocks").get(id)!.get("sys:children") as Y.Array<string>
    page.transact(() => {
      childrenOf("from").delete(0, ids.length)
      childrenOf("to").insert(0, ids)
    })

    const host = new HelperHost(forkHelper(child), () => {})
    onTestFinished(() => host.shutdown())
    const generation = host.current()
    const ask = async (message: ToHelper): Promise<any> => {
      const answer: any = await host.ask(message as never, generation)
      expect(answer.failed).toBeUndefined()
      return answer.result
    }
    const note = "n"
    await ask({ kind: "load", note, parts: [Y.encodeStateAsUpdate(server)], traces: [], words: false })
    const by = { person: "user:1" }
    await ask({ kind: "apply", note, update, by, change: "c", oneAction: true, room: 100, heavy: false, words: false })
    const closed = await ask({ kind: "close", note, changes: ["c"] })
    const target = [closed.records[0][1].record]
    const undone = await ask({ kind: "undo", note, by, target, later: [], earlier: [], words: false })
    expect(undone).toHaveProperty("made")
  }, 120_000)

  it("is given none of the gateway's environment", async () => {
    process.env.NOTES_TEST_SECRET = "not for the helper"
    await withHelper(async (_live, open) => {
      const answer = await open().read(PERSON, named<string[]>("environment"), yes)
      if ("refused" in answer) throw new Error(answer.refused)
      expect(answer.result.filter((name) => !["SystemRoot", "SystemDrive", "TEMP", "TMP", "TZ"].includes(name)))
        // What Node itself puts there for a child it starts.
        .toEqual(expect.not.arrayContaining(["NOTES_TEST_SECRET", "HOME", "PATH", "HUNDREDFOLD_HOME"]))
    })
  }, 30_000)

  it("has no database, log file or configuration in it", async () => {
    const built = await bundle(path.join(HERE, "../helper-entry.ts"), path.join(folder, "entry.mjs"))
    const inside = Object.keys(built.metafile.inputs)
    expect(inside.some((file) => file.endsWith("helper-note.ts"))).toBe(true)
    // Of what is shared, only the protocol's: constants and judges of plain values, which the page has too.
    expect(inside.filter((file) => /shared\/(?!gateway-events\.)|live-store|live-note|better-sqlite3/.test(file))).toEqual([])
    const outside = built.metafile.outputs[Object.keys(built.metafile.outputs)[0]].imports.map((one) => one.path)
    // The document, and what turns it into Markdown and back.
    expect([...new Set(outside.filter((name) => !name.startsWith("node:")))].sort()).toEqual([
      "@hundredfold/gateway-events", "fractional-indexing", "mdast-util-from-markdown", "mdast-util-gfm", "mdast-util-math", "micromark-extension-gfm",
      "micromark-extension-math", "yjs",
    ])
  }, 30_000)
})
