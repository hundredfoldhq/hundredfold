/**
 * A note's live connection on a gateway that asks nobody to sign in: what a page had typed when its connection went is
 * stored all the same, though part of what says it is the app is read off the connection. It has a gateway of its own,
 * so it also stops one while an update is still being applied.
 */
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import yaml from "js-yaml"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { StartHelper } from "../helper-host.js"
import type { Faults } from "./in-process.js"
import { connectPage } from "./socket-client.js"

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-socket-off-"))

const helper = vi.hoisted(() => ({ start: undefined as undefined | StartHelper }))
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}))

const faults: Faults = {}
let port: number
let stop: () => Promise<void>
const base = () => `http://127.0.0.1:${port}`

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess({ lasts: (message) => faults.lasts?.(message) })
  const probe = net.createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  port = (probe.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  const home = process.env.HUNDREDFOLD_HOME!
  fs.mkdirSync(path.join(home, "org"), { recursive: true })
  fs.writeFileSync(path.join(home, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1", authRequired: false },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Live notes", operatorName: "Olive", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
  }))
  const { startGateway } = await import("../../../gateway/server.js")
  const { loadConfig } = await import("../../../shared/config.js")
  stop = await startGateway(loadConfig())
}, 120_000)

afterAll(async () => { await stop?.() }, 60_000)

const headers = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }

describe("with sign-in off", () => {
  it("stores what was typed just before the page went", async () => {
    const made = await fetch(`${base()}/api/human-notes`, {
      method: "POST", headers: { origin: base(), "content-type": "application/json", ...headers },
      body: JSON.stringify({ title: "A note" }),
    })
    const { note } = await made.json() as { note: { id: string } }
    const open = () => connectPage(`ws://127.0.0.1:${port}/ws/human-notes/${note.id}?version=1`, {}, base())
    const paragraph = (doc: Y.Doc): Y.Text => [...doc.getMap<Y.Map<unknown>>("blocks").values()]
      .find((block) => block.get("sys:flavour") === "affine:paragraph")!.get("prop:text") as Y.Text
    const page = open()
    await page.load()
    faults.lasts = (message) => (message.kind === "apply" ? 400 : undefined)
    page.type((doc) => paragraph(doc).insert(0, "typed-and-gone"))
    page.close()
    await page.closed
    await new Promise((resolve) => setTimeout(resolve, 900))
    faults.lasts = undefined
    const after = open()
    await after.load()
    expect(paragraph(after.doc).toString()).toBe("typed-and-gone")
    after.close()
  }, 30_000)

  it("soon tells every page that it is stopping, one that was already closing too, whatever is being applied", async () => {
    const made = await fetch(`${base()}/api/human-notes`, {
      method: "POST", headers: { origin: base(), "content-type": "application/json", ...headers },
      body: JSON.stringify({ title: "Another note" }),
    })
    const { note } = await made.json() as { note: { id: string } }
    const open = () => connectPage(`ws://127.0.0.1:${port}/ws/human-notes/${note.id}?version=1`, {}, base())
    const waiting = open()
    const closing = open()
    await waiting.load()
    await closing.load()
    faults.lasts = (message) => (message.kind === "apply" ? 8_000 : undefined)
    waiting.type((doc) => doc.getMap("test").set("one", 1))
    // A frame of no known kind: this page is closing from here, and waits for what is being applied.
    closing.type((doc) => doc.getMap("test").set("two", 2))
    closing.send(new Uint8Array([99]))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(closing.code()).toBeUndefined()
    const asked = Date.now()
    const stopped = stop()
    stop = async () => {}
    expect(await Promise.all([waiting.closed, closing.closed])).toEqual([1012, 1012])
    // One that comes while the rest of the gateway is still stopping is not taken up.
    const late = open()
    expect(await late.closed).toBe(1006)
    expect(late.heard).toEqual([])
    // A gateway that takes 5 seconds to stop is ended where it is.
    expect(Date.now() - asked).toBeLessThan(3_000)
    await stopped
  }, 30_000)
})
