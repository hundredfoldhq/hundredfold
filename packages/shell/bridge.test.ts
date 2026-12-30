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

// The desktop bridge's drop guard, run against a window that only dispatches events: the page's drop zones sit below
// the window, so by the time an event reaches it a zone that took the drag has already cancelled it.
const guardMarker = 'const DROP_GUARD: &str = r#"'
const dropGuard = library.slice(library.indexOf(guardMarker) + guardMarker.length, library.indexOf('"#;', library.indexOf(guardMarker)))

function dragOver(type: "dragover" | "drop", options: { takenByZone?: boolean; target?: unknown } = {}) {
  const page = new EventTarget()
  new Function("window", dropGuard)(page)
  const event = new Event(type, { cancelable: true }) as Event & { dataTransfer: { dropEffect: string } }
  Object.defineProperty(event, "dataTransfer", { value: { dropEffect: "copy" } })
  if (options.target !== undefined) Object.defineProperty(event, "target", { value: options.target })
  if (options.takenByZone) event.preventDefault()
  page.dispatchEvent(event)
  return event
}

const field = { closest: (selector: string) => (selector.includes("textarea") ? {} : null) }
const plain = { closest: () => null }

describe("native bridge drop guard", () => {
  it("cancels a drag no drop zone took, so a dropped link or file cannot navigate the window", () => {
    for (const type of ["dragover", "drop"] as const) {
      const event = dragOver(type, { target: plain })
      expect(event.defaultPrevented).toBe(true)
      expect(event.dataTransfer.dropEffect).toBe("none")
    }
  })

  it("leaves a drag a drop zone took as the zone left it", () => {
    const event = dragOver("dragover", { takenByZone: true, target: plain })
    expect(event.dataTransfer.dropEffect).toBe("copy")
  })

  it("leaves a text field its own drop", () => {
    for (const type of ["dragover", "drop"] as const) {
      const event = dragOver(type, { target: field })
      expect(event.defaultPrevented).toBe(false)
      expect(event.dataTransfer.dropEffect).toBe("copy")
    }
  })

  it("is part of the desktop bridge only", () => {
    expect(dropGuard).toContain("addEventListener(type")
    expect(library).toContain('.replace("/*drops*/", DROP_GUARD)')
    expect(library).toMatch(/#\[cfg\(not\(desktop\)\)\]\nconst DROP_GUARD: &str = "";/)
  })
})

describe("native bridge links", () => {
  function links() {
    const calls: [string, unknown][] = []
    const callbacks = new Map<number, () => void>()
    const unregistered: number[] = []
    const internals = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (callback: () => void) => {
        callbacks.set(callbacks.size + 1, callback)
        return callbacks.size
      },
      unregisterCallback: (id: number) => { unregistered.push(id) },
      invoke: (command: string, args: unknown) => {
        calls.push([command, args])
        return Promise.resolve(command === "plugin:event|listen" ? 7 : null)
      },
    }
    const page: Record<string, unknown> = { __TAURI_INTERNALS__: internals }
    new Function("window", script)(page)
    const bridge = page.__HUNDREDFOLD_NATIVE__ as {
      links: {
        take(): Promise<string | null>
        onWaiting(callback: () => void): Promise<() => void>
        openInBrowser(input: { url: string }): Promise<void>
      }
    }
    return { links: bridge.links, calls, callbacks, unregistered }
  }

  it("takes a link and hands an address to the browser through the shell's commands", async () => {
    const shell = links()
    await shell.links.take()
    await shell.links.openInBrowser({ url: "https://gateway.example/" })
    expect(shell.calls).toEqual([
      ["app_link_take", {}],
      ["app_link_open_in_browser", { input: { url: "https://gateway.example/" } }],
    ])
  })

  it("calls back while it listens for a waiting link, on the main window's event", async () => {
    const shell = links()
    let waiting = 0
    const stop = await shell.links.onWaiting(() => { waiting += 1 })
    expect(shell.calls).toEqual([
      ["plugin:event|listen", { event: "app-link://waiting", target: { kind: "Window", label: "main" }, handler: 1 }],
    ])
    shell.callbacks.get(1)!()
    expect(waiting).toBe(1)

    stop()
    expect(shell.unregistered).toEqual([1])
    expect(shell.calls.at(-1)).toEqual(["plugin:event|unlisten", { event: "app-link://waiting", eventId: 7 }])
  })
})
