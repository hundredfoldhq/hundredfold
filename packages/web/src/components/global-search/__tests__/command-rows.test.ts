import { describe, expect, it } from "vitest"
import type { AvailableCommand, CommandId, CommandMeta } from "@/lib/commands"
import { commandRows, MATCH_GROUP, OTHER_GROUP, RECENT_GROUP } from "../command-rows"

function command(id: string, category: string, title: string, over: Partial<CommandMeta> = {}): AvailableCommand {
  return { meta: { id: id as CommandId, category, title, ...over }, keybindings: [], run: () => {} }
}

const COMMANDS = [
  command("new-chat", "Chat", "New Chat"),
  command("open-settings", "Preferences", "Open Settings"),
  command("toggle-sidebar", "View", "Toggle Sidebar"),
  command("keyboard-shortcuts", "Help", "Keyboard Shortcuts", { aliases: ["hotkeys"] }),
  command("quick-open", "View", "Quick Open", { palette: false }),
]

const ids = (rows: { id: string }[]) => rows.map(row => row.id)

describe("commandRows", () => {
  it("lists every palette command in catalogue order when nothing is typed, and none that opt out", () => {
    const rows = commandRows(COMMANDS, "", [])
    expect(ids(rows)).toEqual(["new-chat", "open-settings", "toggle-sidebar", "keyboard-shortcuts"])
    expect(new Set(rows.map(row => row.group))).toEqual(new Set([OTHER_GROUP]))
  })

  it("puts the recently used first, under their own label, newest first", () => {
    const rows = commandRows(COMMANDS, "", ["toggle-sidebar", "new-chat"])
    expect(ids(rows)).toEqual(["toggle-sidebar", "new-chat", "open-settings", "keyboard-shortcuts"])
    expect(rows.map(row => row.group)).toEqual([RECENT_GROUP, RECENT_GROUP, OTHER_GROUP, OTHER_GROUP])
  })

  it("shows at most five recents, and skips ids that are no longer available", () => {
    const many = ["a", "b", "c", "d", "e", "f"].map(id => command(id, "X", id.toUpperCase()))
    const rows = commandRows([...many, ...COMMANDS], "", ["gone", "a", "b", "c", "d", "e", "f"])
    expect(rows.filter(row => row.group === RECENT_GROUP).map(row => row.id)).toEqual(["a", "b", "c", "d", "e"])
    expect(ids(rows)).not.toContain("gone")
    // The sixth is not lost, it is listed with the rest.
    expect(rows.find(row => row.id === "f")?.group).toBe(OTHER_GROUP)
  })

  it("never lists a command twice", () => {
    const rows = commandRows(COMMANDS, "", ["new-chat", "new-chat"])
    expect(ids(rows).filter(id => id === "new-chat")).toHaveLength(1)
  })

  it("filters on the 'Category: Title' label, ranked, with the match marked", () => {
    const rows = commandRows(COMMANDS, "sett", ["new-chat"])
    expect(ids(rows)).toEqual(["open-settings"])
    expect(rows[0].group).toBe(MATCH_GROUP)
    expect(rows[0].label).toBe("Preferences: Open Settings")
    expect(rows[0].positions.map(at => rows[0].label[at]).join("")).toBe("Sett")
  })

  it("matches on the category as well as the title", () => {
    expect(ids(commandRows(COMMANDS, "view", []))).toEqual(["toggle-sidebar"])
  })

  it("finds a command by an alias, with nothing in its label marked", () => {
    const rows = commandRows(COMMANDS, "hotkeys", [])
    expect(ids(rows)).toEqual(["keyboard-shortcuts"])
    expect(rows[0].positions).toEqual([])
  })

  it("ranks a label hit above an alias hit", () => {
    const aliased = command("a", "Misc", "Something Else", { aliases: ["new chat"] })
    expect(ids(commandRows([aliased, ...COMMANDS], "new chat", []))).toEqual(["new-chat", "a"])
  })

  it("lets the run order break a tie between equally good matches", () => {
    const twins = [command("one", "Same", "Twin"), command("two", "Same", "Twin")]
    expect(ids(commandRows(twins, "twin", ["two"]))).toEqual(["two", "one"])
    expect(ids(commandRows(twins, "twin", ["one"]))).toEqual(["one", "two"])
  })

  it("lists nothing the filter does not reach", () => {
    expect(commandRows(COMMANDS, "zzzz", [])).toEqual([])
  })
})
