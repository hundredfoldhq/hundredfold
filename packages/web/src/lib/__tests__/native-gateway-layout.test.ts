import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { createNativeGatewayProfiles } from "../native-gateway-profiles"
import {
  GATEWAY_SETTINGS_FIELDS,
  PROFILE_BOUND_KEYS,
  PROFILE_BOUND_PREFIXES,
  SESSION_BOUND_KEYS,
  SETTINGS_KEY,
  forgetProfileBoundStorage,
  onGatewayLayoutSwitch,
  reconcileProfileBoundStorage,
  switchProfileBoundStorage,
} from "../native-gateway-layout"
import { appStorageKey } from "../app-storage-keys"
import { noteDraftKey } from "@/routes/notes/note-content"
import { BOARD_FILTERS_STORAGE_KEY } from "../todo-filters"
import { TAB_UNREAD_STORAGE_KEY } from "@/routes/chat/layout/tab-unread"
import { INSPECTOR_STORAGE_KEY } from "@/components/chat/inspector/inspector-store"
import { TODOS_TAB_LOCATION_KEY } from "@/routes/todos/board/todos-tab-location"
import { SPLIT_LAYOUT_STORAGE_KEY } from "@/routes/chat/layout/split-layout-storage"
import { WORKING_SET_STORAGE_KEY } from "@/routes/chat/working-set"
import { MemoryStorage, bridgeFixture, deferred } from "./native-gateway-fixtures"
import { DEFAULTS, type HundredfoldSettings } from "../settings"

const TABS = "hundredfold-chat-tabs"
const SPLIT = SPLIT_LAYOUT_STORAGE_KEY
// The keys the app really writes, built the way the app builds them.
const NOTE_DRAFT = noteDraftKey("README.md")

function seeded(): MemoryStorage {
  const storage = new MemoryStorage()
  storage.setItem(TABS, '["a-session"]')
  storage.setItem(SPLIT, '{"a":1}')
  storage.setItem(NOTE_DRAFT, "draft of a")
  storage.setItem("hundredfold-theme", "dark")
  return storage
}

describe("per-gateway layout storage", () => {
  it("moves the live layout into the outgoing gateway's stash and clears it for the next", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(TABS)).toBeNull()
    expect(storage.getItem(SPLIT)).toBeNull()
    expect(storage.getItem(NOTE_DRAFT)).toBeNull()
    // Not gateway state: it stays where it is.
    expect(storage.getItem("hundredfold-theme")).toBe("dark")
  })

  it("brings a gateway's own layout back when it is opened again", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    storage.setItem(TABS, '["b-session"]')
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBe('["a-session"]')
    expect(storage.getItem(SPLIT)).toBe('{"a":1}')
    expect(storage.getItem(NOTE_DRAFT)).toBe("draft of a")
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(TABS)).toBe('["b-session"]')
    expect(storage.getItem(SPLIT)).toBeNull()
  })

  it("drops live layout that belonged to no gateway instead of handing it to the next", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, undefined, "native:b")
    expect(storage.getItem(TABS)).toBeNull()
    expect(storage.getItem(NOTE_DRAFT)).toBeNull()
  })

  it("keeps the layout of a gateway that was left with nothing open empty on return", () => {
    const storage = new MemoryStorage()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    storage.setItem(TABS, '["b-session"]')
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("restores only profile-bound keys from a stash", () => {
    const storage = new MemoryStorage()
    storage.setItem("hundredfold.native.gateway-layout:native:b", JSON.stringify({ [TABS]: "[]", "hundredfold-theme": "evil", "hundredfold.native.gateway-profiles.v1": "{}" }))
    switchProfileBoundStorage(storage, undefined, "native:b")
    expect(storage.getItem(TABS)).toBe("[]")
    expect(storage.getItem("hundredfold-theme")).toBeNull()
    expect(storage.getItem("hundredfold.native.gateway-profiles.v1")).toBeNull()
  })

  it("survives a stash that is not a JSON object", () => {
    const storage = new MemoryStorage()
    storage.setItem("hundredfold.native.gateway-layout:native:b", "not json")
    expect(() => switchProfileBoundStorage(storage, undefined, "native:b")).not.toThrow()
    storage.setItem("hundredfold.native.gateway-layout:native:b", "[1]")
    expect(() => switchProfileBoundStorage(storage, undefined, "native:b")).not.toThrow()
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("forgetting a gateway deletes its stash", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    forgetProfileBoundStorage(storage, "native:a")
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("forgetting a gateway deletes what its apps stored, and no other gateway's", () => {
    const storage = new MemoryStorage()
    const mine = appStorageKey("meal-prep", "native:https://a.test")
    // The same address on another port is another gateway.
    const others = [appStorageKey("meal-prep", "native:https://a.test:7799"), appStorageKey("meal-prep", "native:https://b.test"), "hundredfold-theme"]
    for (const key of [mine, ...others]) storage.setItem(key, "x")
    forgetProfileBoundStorage(storage, "native:https://a.test")
    expect(storage.getItem(mine)).toBeNull()
    for (const key of others) expect(storage.getItem(key), key).toBe("x")
  })

  it("keeps clearing the live layout when the stash cannot be written", () => {
    const storage = seeded()
    storage.setItem = () => { throw new Error("quota") }
    expect(() => switchProfileBoundStorage(storage, "native:a", "native:b")).not.toThrow()
    expect(storage.getItem(TABS)).toBeNull()
  })
})

describe("per-gateway layout through the profile manager", () => {
  async function twoGateways(storage: Storage) {
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: ({ from, to }) => switchProfileBoundStorage(storage, from, to),
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    return { profiles, alpha, beta }
  }

  it("gives each gateway its own tabs and restores them on the way back", async () => {
    const storage = new MemoryStorage()
    const { profiles, alpha, beta } = await twoGateways(storage)
    storage.setItem(TABS, '["alpha-1","alpha-2"]')

    await profiles.select(beta.id)
    expect(storage.getItem(TABS)).toBeNull()
    storage.setItem(TABS, '["beta-1"]')

    await profiles.select(alpha.id)
    expect(storage.getItem(TABS)).toBe('["alpha-1","alpha-2"]')
    await profiles.select(beta.id)
    expect(storage.getItem(TABS)).toBe('["beta-1"]')
  })

  it("hands the layout back when the gateway being opened is removed mid-switch", async () => {
    const storage = new MemoryStorage()
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: async ({ from, to }) => {
        switchProfileBoundStorage(storage, from, to)
        // The removal lands while the change is being prepared.
        if (to?.endsWith(":7780")) await profiles.remove(to)
      },
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    storage.setItem(TABS, '["alpha-1"]')
    await expect(profiles.select(beta.id)).rejects.toThrow()
    expect(profiles.snapshot().activeId).toBe(alpha.id)
    expect(storage.getItem(TABS)).toBe('["alpha-1"]')
    expect(storage.getItem(`hundredfold.native.gateway-layout:${beta.id}`)).toBeNull()
  })

  it("forgets what was held for a removed gateway", async () => {
    const storage = new MemoryStorage()
    const { profiles, alpha, beta } = await twoGateways(storage)
    await profiles.select(beta.id)
    storage.setItem(TABS, '["beta-1"]')
    await profiles.select(alpha.id)
    await profiles.remove(beta.id)
    expect(storage.getItem(`hundredfold.native.gateway-layout:${beta.id}`)).toBeNull()
  })
})

describe("what the app really writes", () => {
  it("is all handed over, by the keys the writers use", () => {
    const keys = [
      TABS,
      SPLIT,
      WORKING_SET_STORAGE_KEY,
      INSPECTOR_STORAGE_KEY,
      TAB_UNREAD_STORAGE_KEY,
      TODOS_TAB_LOCATION_KEY,
      BOARD_FILTERS_STORAGE_KEY,
      NOTE_DRAFT,
      "hundredfold:notes:last-location:v1",
      "hundredfold-command-recent",
      "hundredfold-chat-new-session-selector",
      "hundredfold-sidebar-tree-collapsed",
      "hundredfold-sub-board-tab:todo-1",
      "hundredfold-view-mode-session-1",
      "hundredfold-intermediate-session-1",
      "hundredfold.plugin.example.state",
    ]
    const storage = new MemoryStorage()
    for (const key of keys) storage.setItem(key, "of a")
    switchProfileBoundStorage(storage, "native:a", "native:b")
    for (const key of keys) expect(storage.getItem(key), key).toBeNull()
    switchProfileBoundStorage(storage, "native:b", "native:a")
    for (const key of keys) expect(storage.getItem(key), key).toBe("of a")
  })

  it("never lets an unsaved note draft of one gateway reach the next", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(noteDraftKey("README.md"))).toBeNull()
  })

  it("accounts for every key a storage writer in the app uses", () => {
    // Keys that are the person's, or that already name their gateway, and so stay put on a switch.
    const neutral = [
      "hundredfold-theme", "hundredfold-chat-sidebar-width", "hundredfold-shell-sidebar",
      "hundredfold-chat-list-open", "hundredfold-sidebar-focus-mode", "hundredfold-sidebar-older-expanded",
      "hundredfold-sidebar-pinned-expanded", "hundredfold-model-picker-expanded", "hundredfold-board-phone-view",
      "hundredfold-board-show-sub-todos", "hundredfold.chatSendDelivery", "hundredfold:voice-debug",
      // Whether the chat inspector's session tree shows the whole tree or the chat's children: a view choice that names no session.
      "hundredfold-inspector-sessions-scope",
      // Day, Agenda or Month in the calendar's sidebar: how the person likes to look at any calendar.
      "hundredfold-calendar-sidebar-view",
      // Which commands the person ran last: command ids name no gateway.
      "hundredfold-command-mru",
      // Drafts are kept under the origin of the gateway they were written for.
      "hundredfold-chat-draft:",
      // A memory entry half typed, kept the same way.
      "hundredfold-memory-draft:",
      "hundredfold:chunk-retry:",
      "hundredfold:menu-shortcut",
      "hundredfold.native.gateway-profiles.v1",
      "hundredfold.native.gateway-notice",
      "hundredfold.native.gateway-layout",
      // The numbers of the notifications this phone holds: the phone's, whichever gateway is open, so a switch must not hide them from the next sync that takes them back.
      "hundredfold.phone-notice-ids",
      // The names of window messages between the dashboard and an app's frame, not of anything stored.
      "hundredfold:app-frame-",
      // What an app stored: the entry has its gateway in its name, and goes when that gateway is forgotten.
      "hundredfold.app-storage:",
      // That the browser's "Open in app" offer was dismissed: a browser key, and the app never shows the offer.
      "hundredfold-open-in-app-dismissed",
    ]
    const sessionBound: readonly string[] = SESSION_BOUND_KEYS
    const accounted = (literal: string) =>
      (PROFILE_BOUND_KEYS as readonly string[]).includes(literal) ||
      PROFILE_BOUND_PREFIXES.some((prefix) => literal.startsWith(prefix)) ||
      sessionBound.includes(literal) ||
      // Split field by field: see "the stored display settings".
      literal === SETTINGS_KEY ||
      neutral.some((key) => literal === key || literal.startsWith(key))
    const root = resolve(__dirname, "../..")
    const files: string[] = []
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name)
        if (statSync(path).isDirectory()) {
          if (name !== "__tests__" && name !== "node_modules") walk(path)
        } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
          // It names the codename prefix itself, to copy keys across a rename, not any one key.
          if (!path.endsWith("legacy-storage.ts")) files.push(path)
        }
      }
    }
    walk(root)
    const unaccounted: string[] = []
    for (const file of files) {
      const source = readFileSync(file, "utf8")
      if (!/localStorage|sessionStorage|Pick<Storage|: Storage/.test(source)) continue
      for (const match of source.matchAll(/["'`](hundredfold[-:.][\w:.-]*)/g)) {
        if (!accounted(match[1]!)) unaccounted.push(`${file.slice(root.length + 1)}: ${match[1]}`)
      }
    }
    expect(unaccounted).toEqual([])
  })
})

describe("nothing of one gateway is readable under another", () => {
  const OWNER = "hundredfold.native.gateway-layout-owner"
  const STASH = "hundredfold.native.gateway-layout:"
  const MARK = "of-gateway-a"

  /** Every key the app writes that names gateway content, holding something of gateway A. */
  function seedA(storage: MemoryStorage): Record<string, string> {
    sessionStorage.clear()
    const written: Record<string, string> = {}
    for (const key of PROFILE_BOUND_KEYS) written[key] = `${MARK}:${key}`
    for (const prefix of PROFILE_BOUND_PREFIXES) written[`${prefix}x`] = `${MARK}:${prefix}`
    for (const [key, value] of Object.entries(written)) storage.setItem(key, value)
    const settings = { textScale: 1.1, ...Object.fromEntries(GATEWAY_SETTINGS_FIELDS.map((field) => [field, `${MARK}:${field}`])) }
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    for (const key of SESSION_BOUND_KEYS) sessionStorage.setItem(key, `${MARK}:${key}`)
    storage.setItem(OWNER, "native:a")
    return written
  }

  function readable(storage: MemoryStorage): string[] {
    const found: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)!
      if (key.startsWith(STASH)) continue
      if (storage.getItem(key)!.includes(MARK)) found.push(key)
    }
    for (const key of SESSION_BOUND_KEYS) if (sessionStorage.getItem(key)?.includes(MARK)) found.push(`session:${key}`)
    return found
  }

  it("switching A to B and back: B reads none of A, and A gets all of it back", () => {
    const storage = new MemoryStorage()
    const written = seedA(storage)
    // What startup does when the page starts again on B.
    reconcileProfileBoundStorage(storage, "native:b", ["native:a", "native:b"])
    expect(readable(storage)).toEqual([])
    expect(JSON.parse(storage.getItem(SETTINGS_KEY)!).textScale).toBe(1.1)

    reconcileProfileBoundStorage(storage, "native:a", ["native:a", "native:b"])
    for (const [key, value] of Object.entries(written)) expect(storage.getItem(key), key).toBe(value)
    const settings = JSON.parse(storage.getItem(SETTINGS_KEY)!)
    for (const field of GATEWAY_SETTINGS_FIELDS) expect(settings[field], field).toBe(`${MARK}:${field}`)
  })

  it("removing A while B is open leaves nothing of A anywhere", () => {
    const storage = new MemoryStorage()
    seedA(storage)
    reconcileProfileBoundStorage(storage, "native:b", ["native:a", "native:b"])
    forgetProfileBoundStorage(storage, "native:a")
    const all = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)!)
    expect(all.filter((value) => value.includes(MARK))).toEqual([])
  })
})

describe("the stored display settings", () => {
  const settingsOf = (storage: MemoryStorage) => JSON.parse(storage.getItem(SETTINGS_KEY) ?? "{}") as Partial<HundredfoldSettings>
  const ALPHA_SETTINGS = {
    ...DEFAULTS,
    textScale: 1.1,
    accentColor: "#336699",
    companyName: "Alpha Works",
    portalName: "Alpha",
    portalEmoji: "🅰️",
    operatorName: "Alpha Operator",
    operatorEmoji: "🦊",
    employeeOverrides: { "alpha-coo": { emoji: "🐙" } },
  }

  it("never shows one gateway's names under another, and keeps the person's own settings", () => {
    const storage = seeded()
    storage.setItem(SETTINGS_KEY, JSON.stringify(ALPHA_SETTINGS))
    switchProfileBoundStorage(storage, "native:a", "native:b")
    const onBeta = settingsOf(storage)
    for (const field of GATEWAY_SETTINGS_FIELDS) expect(onBeta, field).not.toHaveProperty(field)
    expect(onBeta.textScale).toBe(1.1)
    expect(onBeta.accentColor).toBe("#336699")
    expect(storage.getItem(SETTINGS_KEY)).not.toContain("Alpha")
  })

  it("brings a gateway's names back with it, and the person's latest settings with them", () => {
    const storage = seeded()
    storage.setItem(SETTINGS_KEY, JSON.stringify(ALPHA_SETTINGS))
    switchProfileBoundStorage(storage, "native:a", "native:b")
    // On beta: its own name arrives, and the person changes the text size.
    storage.setItem(SETTINGS_KEY, JSON.stringify({ ...settingsOf(storage), portalName: "Beta", textScale: 1.25 }))
    switchProfileBoundStorage(storage, "native:b", "native:a")
    const onAlpha = settingsOf(storage)
    for (const field of GATEWAY_SETTINGS_FIELDS) expect(onAlpha[field], field).toEqual(ALPHA_SETTINGS[field])
    expect(onAlpha.textScale).toBe(1.25)
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(settingsOf(storage).portalName).toBe("Beta")
  })

  it("drops a removed gateway's names with it", () => {
    const storage = seeded()
    storage.setItem(SETTINGS_KEY, JSON.stringify(ALPHA_SETTINGS))
    switchProfileBoundStorage(storage, "native:a", "native:b")
    forgetProfileBoundStorage(storage, "native:a")
    const everything = Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index)!
      return `${key}=${storage.getItem(key)}`
    }).join("\n")
    expect(everything).not.toContain("Alpha")
  })

  it("does not carry settings it cannot read to the next gateway", () => {
    const storage = seeded()
    storage.setItem(SETTINGS_KEY, "{not json")
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(SETTINGS_KEY)).toBeNull()
  })

  it("puts every settings field on one side: the gateway's or the person's", () => {
    // The person's: how this screen reads, whichever gateway is open.
    const person = ["accentColor", "iconBgHidden", "emojiOnly", "language", "textScale"]
    const gateway: readonly string[] = GATEWAY_SETTINGS_FIELDS
    expect([...person, ...gateway].sort()).toEqual(Object.keys(DEFAULTS).sort())
  })
})

describe("who the live keys belong to", () => {
  const OWNER = "hundredfold.native.gateway-layout-owner"

  it("marks the live keys with the gateway they were handed to", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(OWNER)).toBe("native:b")
    switchProfileBoundStorage(storage, "native:b", undefined)
    expect(storage.getItem(OWNER)).toBeNull()
  })

  it("stashes keys left under another gateway when the shell's record names a different one", () => {
    // Killed between a switch and the page's storage being flushed: the keys are still the previous gateway's.
    const storage = seeded()
    storage.setItem(OWNER, "native:a")
    storage.setItem("hundredfold.native.gateway-layout:native:b", JSON.stringify({ [TABS]: '["b-1"]' }))
    reconcileProfileBoundStorage(storage, "native:b", ["native:a", "native:b"])
    expect(storage.getItem(TABS)).toBe('["b-1"]')
    expect(storage.getItem(NOTE_DRAFT)).toBeNull()
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBe('["a-session"]')
    expect(storage.getItem(NOTE_DRAFT)).toBe("draft of a")
  })

  it("drops keys whose gateway is no longer paired", () => {
    const storage = seeded()
    storage.setItem(OWNER, "native:gone")
    reconcileProfileBoundStorage(storage, "native:b", ["native:b"])
    expect(storage.getItem(TABS)).toBeNull()
    expect(storage.getItem("hundredfold.native.gateway-layout:native:gone")).toBeNull()
  })

  it("leaves keys that are the active gateway's alone, and takes unmarked ones as its own", () => {
    const storage = seeded()
    reconcileProfileBoundStorage(storage, "native:a", ["native:a"])
    expect(storage.getItem(TABS)).toBe('["a-session"]')
    expect(storage.getItem(OWNER)).toBe("native:a")
    reconcileProfileBoundStorage(storage, "native:a", ["native:a"])
    expect(storage.getItem(TABS)).toBe('["a-session"]')
  })

  it("tells the modules holding what they read to forget it", () => {
    const storage = seeded()
    let told = 0
    const stop = onGatewayLayoutSwitch(() => { told += 1 })
    switchProfileBoundStorage(storage, "native:a", "native:b")
    stop()
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(told).toBe(1)
  })
})

describe("quick successive switches", () => {
  it("hand each gateway its own layout when a second switch starts before the first has finished", async () => {
    const storage = new MemoryStorage()
    const { bridge } = bridgeFixture()
    const gate = deferred<void>()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: async ({ from, to }) => {
        // The first change waits as a real one does for in-flight queries to be cancelled.
        if (to?.endsWith(":7780")) await gate.promise
        switchProfileBoundStorage(storage, from, to)
      },
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const gamma = await profiles.pair("http://127.0.0.1:7781", "gamma")
    storage.setItem(TABS, '["a-tab"]')
    storage.setItem(`hundredfold.native.gateway-layout:${beta.id}`, JSON.stringify({ [TABS]: '["b-tab"]' }))

    const toBeta = profiles.select(beta.id)
    const toGamma = profiles.select(gamma.id)
    gate.resolve()
    await Promise.allSettled([toBeta, toGamma])

    expect(profiles.snapshot().activeId).toBe(gamma.id)
    expect(JSON.parse(storage.getItem(`hundredfold.native.gateway-layout:${alpha.id}`)!)[TABS]).toBe('["a-tab"]')
    expect(JSON.parse(storage.getItem(`hundredfold.native.gateway-layout:${beta.id}`)!)[TABS]).toBe('["b-tab"]')
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("end on the gateway picked last, even when it is the one being left", async () => {
    const storage = new MemoryStorage()
    const { bridge } = bridgeFixture()
    const gate = deferred<void>()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: async ({ from, to }) => {
        if (to?.endsWith(":7780")) await gate.promise
        switchProfileBoundStorage(storage, from, to)
      },
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    storage.setItem(TABS, '["a-tab"]')

    // Beta is picked, then alpha again while the switch to beta is still under way.
    const toBeta = profiles.select(beta.id)
    const backToAlpha = profiles.select(alpha.id)
    gate.resolve()
    await Promise.allSettled([toBeta, backToAlpha])

    expect(profiles.snapshot().activeId).toBe(alpha.id)
    expect(storage.getItem(TABS)).toBe('["a-tab"]')
    // Settled on alpha, picking it again changes nothing.
    await profiles.select(alpha.id)
    expect(profiles.snapshot().activeId).toBe(alpha.id)
  })
})
