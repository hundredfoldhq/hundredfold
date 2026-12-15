import "@/test/preload-dialogs"
import { fireEvent, renderHook, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn() }))

vi.mock("@/lib/search-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/search-api")>()
  return { ...actual, searchGlobal: mocks.searchGlobal }
})
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))
vi.mock("@/lib/commands", async importOriginal => (await import("./fake-commands")).withFakeRegistry(importOriginal))

import { formatKeybinding } from "@/lib/commands"
import { renderOverlay, searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"
import { FIXTURES, disabled, resetFakeCommands, runs, useFakeAvailableCommands } from "./fake-commands"

const RESULTS = [
  searchResult({ kind: "todo", id: "ABC-123", preview: { title: "Fix the thing", excerpt: "", url: "/todos/ABC-123" }, url: "/todos/ABC-123" }),
]

function type(query: string) {
  fireEvent.change(searchField(), { target: { value: query } })
}

const rowIds = () => screen.getAllByRole("option").map(node => node.getAttribute("data-testid")?.replace("command-row-", ""))
const dialogOpen = () => document.querySelector("input[aria-label^='Search']") !== null

describe("the palette's two modes", () => {
  beforeEach(() => {
    resetFakeCommands()
    mocks.searchGlobal.mockReset()
    mocks.searchGlobal.mockResolvedValue(searchResponse({ results: RESULTS }))
  })

  describe("switching with '>'", () => {
    it("is quick open with no prefix: the search runs, and no command is listed", async () => {
      renderOverlay()
      type("fix")
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
      expect(mocks.searchGlobal).toHaveBeenCalledWith(expect.objectContaining({ q: "fix" }), expect.anything())
    })

    it("becomes the command list when a '>' is typed, and stops searching", async () => {
      renderOverlay()
      type("fix")
      await screen.findByTestId("search-row-todo:ABC-123")
      mocks.searchGlobal.mockClear()

      type(">")
      expect(screen.getByTestId("command-row-new-chat")).toBeTruthy()
      expect(screen.queryByTestId("search-row-todo:ABC-123")).toBeNull()
      type(">sett")
      expect(rowIds()).toEqual(["open-settings"])
      // The text after the '>' filters commands; it is never sent as a search.
      expect(mocks.searchGlobal.mock.calls.every(([params]) => !String(params.q).includes("sett"))).toBe(true)
    })

    it("goes back to quick open when the '>' is deleted", async () => {
      renderOverlay()
      type(">")
      expect(screen.getByTestId("command-row-new-chat")).toBeTruthy()

      type("")
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
      expect(screen.getByTestId("search-preview-hint")).toBeTruthy()

      type("fix")
      await screen.findByTestId("search-row-todo:ABC-123")
    })

    it("treats a '>' anywhere but the first character as text", async () => {
      renderOverlay()
      type("a > b")
      await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalledWith(expect.objectContaining({ q: "a > b" }), expect.anything()))
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
    })

    it("follows the mode in its placeholder, its hint and its footer", () => {
      renderOverlay()
      expect(searchField().placeholder).toBe("Search Todos, chats, notes, people… — type > for commands")
      expect(screen.getByTestId("search-footer").textContent).toContain("search literally")

      type(">")
      expect(searchField().placeholder).toBe("Type a command name")
      const footer = screen.getByTestId("search-footer").textContent ?? ""
      expect(footer).toContain("run")
      expect(footer).not.toContain("search literally")

      type("")
      expect(searchField().placeholder).toContain("type > for commands")
    })
  })

  describe("the opening mode", () => {
    it("opens on quick open by default and when asked for it", () => {
      renderOverlay()
      expect(searchField().value).toBe("")
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
    })

    it("opens on the command list when asked for commands, with '>' in the field", () => {
      renderOverlay({ initialMode: "commands" })
      expect(searchField().value).toBe(">")
      expect(screen.getByTestId("command-row-new-chat")).toBeTruthy()
      expect(searchField().placeholder).toBe("Type a command name")
    })

    it("opens on quick open when asked for it, whatever it was last time", () => {
      renderOverlay({ initialMode: "quick" })
      expect(searchField().value).toBe("")
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
    })

    it("seeds a typed query over the mode", () => {
      renderOverlay({ initialMode: "quick", initialQuery: ">sett" })
      expect(searchField().value).toBe(">sett")
      expect(rowIds()).toEqual(["open-settings"])
    })
  })

  describe("the command list", () => {
    it("lists the available commands that belong in the palette, in order, and no other", () => {
      renderOverlay({ initialMode: "commands" })
      expect(rowIds()).toEqual([
        "new-chat", "open-settings", "keyboard-shortcuts", "close-all-tabs", "toggle-sidebar",
        "todo-assign", "todo-move", "todo-new", "cron-run",
      ])
      // `quick-open` opts out of the palette.
      expect(screen.queryByTestId("command-row-quick-open")).toBeNull()
    })

    it("leaves out a command that is not available", async () => {
      disabled.add("toggle-sidebar")
      renderOverlay({ initialMode: "commands" })
      expect(screen.queryByTestId("command-row-toggle-sidebar")).toBeNull()
    })

    it("reads each row as 'Category: Title'", () => {
      renderOverlay({ initialMode: "commands" })
      expect(screen.getByTestId("command-row-new-chat").textContent).toContain("Chat: New Chat")
      expect(screen.getByTestId("command-row-todo-assign").textContent).toContain("Todo: Assign…")
      expect(screen.getByTestId("command-row-cron-run").textContent).toContain("Cron: Run Now…")
    })

    it("marks the letters that matched", () => {
      renderOverlay({ initialMode: "commands" })
      type(">sett")
      const marks = [...screen.getByTestId("command-row-open-settings").querySelectorAll("mark")].map(node => node.textContent)
      expect(marks.join("")).toBe("Sett")
    })

    it("ranks by match, with a command found by its alias", () => {
      renderOverlay({ initialMode: "commands" })
      type(">hotkeys")
      expect(rowIds()).toEqual(["keyboard-shortcuts"])
      type(">shortc")
      expect(rowIds()).toEqual(["keyboard-shortcuts"])
    })

    it("says so when nothing matches", () => {
      renderOverlay({ initialMode: "commands" })
      type(">zzzzqq")
      expect(screen.getByTestId("command-list-empty")).toBeTruthy()
    })

    it("wraps the arrows at both ends", () => {
      renderOverlay({ initialMode: "commands" })
      const total = rowIds().length
      const selected = () => rowIds()[screen.getAllByRole("option").findIndex(node => node.getAttribute("aria-selected") === "true")]
      const first = selected()
      fireEvent.keyDown(searchField(), { key: "ArrowUp" })
      expect(selected()).toBe(rowIds()[total - 1])
      fireEvent.keyDown(searchField(), { key: "ArrowDown" })
      expect(selected()).toBe(first)
    })

    it("closes on Escape, without clearing the filter first", async () => {
      renderOverlay({ initialMode: "commands" })
      type(">sett")
      fireEvent.keyDown(searchField(), { key: "Escape" })
      await waitFor(() => expect(dialogOpen()).toBe(false))
    })
  })

  describe("the binding column", () => {
    it("shows a command's first binding, formatted", () => {
      renderOverlay({ initialMode: "commands" })
      expect(screen.getByTestId("command-keys-open-settings").textContent).toBe(formatKeybinding(FIXTURES[1].keybindings![0]))
      expect(screen.getByTestId("command-keys-toggle-sidebar").textContent).toMatch(/^(Ctrl\+B|⌘B)$/)
    })

    it("shows a chord as its two steps", () => {
      renderOverlay({ initialMode: "commands" })
      expect(screen.getByTestId("command-keys-close-all-tabs").textContent).toMatch(/^(Ctrl\+K Ctrl\+W|⌘K ⌘W)$/)
      expect(screen.getByTestId("command-keys-keyboard-shortcuts").textContent).toMatch(/^(Ctrl\+K Ctrl\+S|⌘K ⌘S)$/)
    })

    it("lists every binding of a command on the cell, and leaves the cell off when it has none", () => {
      renderOverlay({ initialMode: "commands" })
      expect(screen.getByTestId("command-keys-keyboard-shortcuts").getAttribute("title")).toMatch(/, \?$/)
      expect(screen.queryByTestId("command-keys-todo-new")).toBeNull()
    })
  })

  describe("running a command", () => {
    it("runs the selected command on Enter, after the palette has closed", async () => {
      let openWhenRun: boolean | undefined
      runs["new-chat"].mockImplementation(() => { openWhenRun = dialogOpen() })
      renderOverlay({ initialMode: "commands" })
      type(">new chat")
      fireEvent.keyDown(searchField(), { key: "Enter" })

      await waitFor(() => expect(runs["new-chat"]).toHaveBeenCalledTimes(1))
      expect(openWhenRun).toBe(false)
      expect(dialogOpen()).toBe(false)
    })

    it("runs a clicked row too, and only that one", async () => {
      renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-open-settings"))
      await waitFor(() => expect(runs["open-settings"]).toHaveBeenCalledTimes(1))
      expect(runs["new-chat"]).not.toHaveBeenCalled()
    })

    it("does nothing on Enter when no command matches", () => {
      renderOverlay({ initialMode: "commands" })
      type(">zzzzqq")
      fireEvent.keyDown(searchField(), { key: "Enter" })
      for (const spy of Object.values(runs)) expect(spy).not.toHaveBeenCalled()
      expect(dialogOpen()).toBe(true)
    })

    it("keeps the palette open for a verb's command: it opens a form instead", () => {
      renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-todo-move"))
      expect(dialogOpen()).toBe(true)
      expect(screen.getByTestId("command-verb-pill").textContent).toContain("Todo: Move")
    })
  })

  describe("recently used", () => {
    it("lists the commands run last first, newest first, under their own label", async () => {
      const first = renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-open-settings"))
      await waitFor(() => expect(runs["open-settings"]).toHaveBeenCalled())
      first.unmount()

      const second = renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-toggle-sidebar"))
      await waitFor(() => expect(runs["toggle-sidebar"]).toHaveBeenCalled())
      second.unmount()

      renderOverlay({ initialMode: "commands" })
      expect(rowIds().slice(0, 3)).toEqual(["toggle-sidebar", "open-settings", "new-chat"])
      const groups = screen.getAllByTestId("command-group").map(node => node.textContent)
      expect(groups).toEqual(["recently used", "other commands"])
      // Each command is listed once: the recent ones are not repeated below.
      expect(new Set(rowIds()).size).toBe(rowIds().length)
    })

    it("persists by command id, in localStorage", async () => {
      renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-open-settings"))
      await waitFor(() => expect(runs["open-settings"]).toHaveBeenCalled())
      expect(JSON.parse(localStorage.getItem("hundredfold-command-mru") ?? "[]")).toEqual(["open-settings"])
    })

    it("records a verb's command when it is picked", () => {
      renderOverlay({ initialMode: "commands" })
      fireEvent.click(screen.getByTestId("command-row-todo-new"))
      expect(JSON.parse(localStorage.getItem("hundredfold-command-mru") ?? "[]")).toEqual(["todo-new"])
    })

    it("shows at most five, and skips ids that are no longer available", () => {
      localStorage.setItem("hundredfold-command-mru", JSON.stringify([
        "gone-one", "new-chat", "open-settings", "toggle-sidebar", "close-all-tabs", "keyboard-shortcuts", "todo-new",
      ]))
      renderOverlay({ initialMode: "commands" })
      expect(rowIds().slice(0, 5)).toEqual(["new-chat", "open-settings", "toggle-sidebar", "close-all-tabs", "keyboard-shortcuts"])
      expect(screen.getAllByTestId("command-group")[0].textContent).toBe("recently used")
      expect(rowIds()).not.toContain("gone-one")
      expect(screen.getAllByTestId("command-group")[1].textContent).toBe("other commands")
    })

    it("drops the grouping when a filter is typed", () => {
      localStorage.setItem("hundredfold-command-mru", JSON.stringify(["toggle-sidebar"]))
      renderOverlay({ initialMode: "commands" })
      type(">o")
      expect(screen.getAllByTestId("command-group").map(node => node.textContent)).toEqual(["commands"])
    })
  })

  describe("the verbs' commands", () => {
    it("are registered while the palette is mounted, and gone when it is not", () => {
      const probe = renderHook(() => useFakeAvailableCommands().map(command => command.meta.id))
      expect(probe.result.current).not.toContain("todo-assign")

      const overlay = renderOverlay({ initialMode: "commands" })
      probe.rerender()
      expect(probe.result.current).toEqual(expect.arrayContaining(["todo-assign", "todo-move", "todo-new", "cron-run"]))

      overlay.unmount()
      probe.rerender()
      expect(probe.result.current).not.toContain("todo-assign")
    })
  })
})
