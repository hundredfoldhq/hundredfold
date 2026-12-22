import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// The page-side half of the native bridge, run against a stand-in for the Tauri internals it sits on.
const library = readFileSync(resolve(import.meta.dirname, "src-tauri/src/lib.rs"), "utf8")
const marker = 'const BRIDGE_SCRIPT: &str = r#"'
const script = library
  .slice(library.indexOf(marker) + marker.length, library.indexOf('"#;', library.indexOf(marker)))
  .replace("/*platform*/", "linux")
  .replace("/*localGateway*/", "")
  .replace("/*voice*/", "")
  .replace("/*notices*/", "")
  .replace("/*window*/", "")

interface Harness {
  /** What the page registered for the stream's channel: the entry Tauri's runtime calls with each message. */
  fire(event: unknown): void
  events: unknown[]
  unregistered: number[]
}

function openStream(): Harness {
  const callbacks = new Map<number, (event: unknown) => void>()
  const unregistered: number[] = []
  let sequence = 0
  let channel: { toJSON(): string } | undefined
  const internals = {
    transformCallback: (callback: (event: unknown) => void) => {
      const id = ++sequence
      callbacks.set(id, callback)
      return id
    },
    unregisterCallback: (id: number) => { unregistered.push(id); callbacks.delete(id) },
    invoke: (_command: string, args: { onEvent: { toJSON(): string } }) => {
      channel = args.onEvent
      return Promise.resolve({ streamId: "stream-1" })
    },
  }
  const page: Record<string, unknown> = { __TAURI_INTERNALS__: internals }
  new Function("window", script)(page)
  const events: unknown[] = []
  ;(page.__HUNDREDFOLD_NATIVE__ as { stream(input: unknown, onEvent: (event: unknown) => void): unknown }).stream(
    { action: "open" },
    (event) => events.push(event),
  )
  const id = Number(channel!.toJSON().replace("__CHANNEL__:", ""))
  return { fire: (event) => callbacks.get(id)?.(event), events, unregistered }
}

describe("native bridge stream channel", () => {
  it("hands the page messages in the order they were sent, not the order they arrived", () => {
    const { fire, events } = openStream()

    // A terminal snapshot is over 8 KB, so Tauri delivers it by a fetch: the messages sent after it overtake it.
    fire({ message: { event: "message", text: "reset" }, index: 0 })
    fire({ message: { event: "message", text: "ready" }, index: 2 })
    fire({ message: { event: "message", text: "output" }, index: 3 })
    expect(events).toEqual([{ event: "message", text: "reset" }])

    fire({ message: { event: "message", text: "snapshot" }, index: 1 })
    expect(events).toEqual([
      { event: "message", text: "reset" },
      { event: "message", text: "snapshot" },
      { event: "message", text: "ready" },
      { event: "message", text: "output" },
    ])
  })

  it("ends the channel only after every message sent before the end has been delivered", () => {
    const { fire, events, unregistered } = openStream()

    fire({ end: true, index: 2 })
    fire({ message: { event: "closed" }, index: 1 })
    expect(unregistered).toEqual([])
    fire({ message: { event: "opened" }, index: 0 })

    expect(events).toEqual([{ event: "opened" }, { event: "closed" }])
    expect(unregistered).toHaveLength(1)
  })

  it("still delivers a message that carries no number", () => {
    const { fire, events } = openStream()

    fire({ message: { event: "opened" } })

    expect(events).toEqual([{ event: "opened" }])
  })
})
