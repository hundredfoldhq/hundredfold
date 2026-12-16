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

const pill = () => screen.queryByTestId("command-mode-pill")
const selectedId = () => screen.getAllByRole("option").find(node => node.getAttribute("aria-selected") === "true")?.getAttribute("data-testid")

describe("the palette", () => {
  beforeEach(() => {
    resetFakeCommands()
    mocks.searchGlobal.mockReset()
    mocks.searchGlobal.mockResolvedValue(searchResponse({ results: RESULTS }))
  })

  describe("one search over everything", () => {
    it("finds a command by its name alone, above the results of the same search", async () => {
      renderOverlay()
      type("sett")
      // The command is there at once; the search behind it is still settling.
      expect(rowIds()).toEqual(["open-settings"])
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(rowIds()).toEqual(["open-settings", "search-row-todo:ABC-123"])
      expect(mocks.searchGlobal).toHaveBeenCalledWith(expect.objectContaining({ q: "sett" }), expect.anything())
      expect(screen.getByTestId("command-keys-open-settings")).toBeTruthy()
    })

    it("runs the command on Enter, once the palette has closed, and remembers it", async () => {
      renderOverlay()
      type("close all")
      fireEvent.keyDown(searchField(), { key: "Enter" })
      await waitFor(() => expect(runs["close-all-tabs"]).toHaveBeenCalledTimes(1))
      expect(dialogOpen()).toBe(false)
      expect(JSON.parse(localStorage.getItem("hundredfold-command-mru") ?? "[]")).toEqual(["close-all-tabs"])
    })

    it("runs the arrows from the commands into the results and back", async () => {
      renderOverlay()
      type("sett")
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(selectedId()).toBe("command-row-open-settings")
      expect(screen.getByTestId("command-hint")).toBeTruthy()
      expect(screen.getByTestId("search-footer").textContent).toContain("run")

      fireEvent.keyDown(searchField(), { key: "ArrowDown" })
      expect(selectedId()).toBe("search-row-todo:ABC-123")
      expect(screen.getByTestId("search-preview").textContent).toContain("Fix the thing")
      expect(screen.getByTestId("search-footer").textContent).toContain("open")

      fireEvent.keyDown(searchField(), { key: "ArrowDown" })
      expect(selectedId()).toBe("command-row-open-settings")
      fireEvent.keyDown(searchField(), { key: "ArrowUp" })
      fireEvent.keyDown(searchField(), { key: "Enter" })
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/todos/ABC-123"))
      expect(runs["open-settings"]).not.toHaveBeenCalled()
    })

    it("keeps the command picked with the arrows when the results land under it", async () => {
      renderOverlay()
      type("todo")
      const picked = rowIds()[1]
      fireEvent.keyDown(searchField(), { key: "ArrowDown" })
      expect(selectedId()).toBe(`command-row-${picked}`)
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(selectedId()).toBe(`command-row-${picked}`)
    })

    it("shows the search alone when no command has the words, letters scattered through one included", async () => {
      renderOverlay()
      // "stg" runs through "Open Settings" in order, which the command list would take.
      type("stg")
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(rowIds()).toEqual(["search-row-todo:ABC-123"])
    })

    it("does not say 'No results' under a command that matched", async () => {
      mocks.searchGlobal.mockResolvedValue(searchResponse({ results: [] }))
      renderOverlay()
      type("sett")
      await waitFor(() => expect(screen.queryByTestId("search-list-loading")).toBeNull())
      await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalled())
      expect(rowIds()).toEqual(["open-settings"])
      expect(screen.queryByTestId("search-list-empty")).toBeNull()
    })

    it("lists no command in a search narrowed to one kind, until it is widened", async () => {
      renderOverlay({ initialScope: "todo" })
      type("sett")
      await screen.findByTestId("search-row-todo:ABC-123")
      expect(screen.queryByTestId("command-row-open-settings")).toBeNull()
      fireEvent.click(screen.getByTestId("search-scope-pill"))
      expect(screen.getByTestId("command-row-open-settings")).toBeTruthy()
    })

    it("opens a verb's form from the search, and Backspace goes back to the search", () => {
      renderOverlay()
      type("assign")
      fireEvent.keyDown(searchField(), { key: "Enter" })
      expect(screen.getByTestId("command-verb-pill").textContent).toContain("Todo: Assign")
      fireEvent.keyDown(searchField(), { key: "Backspace" })
      expect(screen.queryByTestId("command-verb-pill")).toBeNull()
      expect(pill()).toBeNull()
      expect(searchField().value).toBe("")
    })

    it("never asks for a '>'", () => {
      renderOverlay()
      const dialog = () => `${document.querySelector("[role='dialog']")?.textContent} ${searchField().placeholder}`
      expect(dialog()).not.toContain(">")
      expect(searchField().placeholder).toBe("Search Todos, chats, notes, people, commands…")
      type("sett")
      expect(dialog()).not.toContain(">")
    })
  })

  describe("the commands alone", () => {
    it("opens on them when asked, with a pill and an empty field", () => {
      renderOverlay({ initialMode: "commands" })
      expect(pill()).toBeTruthy()
      expect(searchField().value).toBe("")
      expect(searchField().placeholder).toBe("Type a command name")
      expect(screen.getByTestId("command-row-new-chat")).toBeTruthy()
      expect(screen.getByTestId("search-footer").textContent).not.toContain("search literally")
    })

    it("filters them by what is typed, and searches nothing else", () => {
      renderOverlay({ initialMode: "commands" })
      type("sett")
      expect(searchField().value).toBe("sett")
      expect(rowIds()).toEqual(["open-settings"])
      expect(mocks.searchGlobal).not.toHaveBeenCalled()
    })

    it("goes to everything on Backspace in an empty field, and not while a filter is there", () => {
      renderOverlay({ initialMode: "commands" })
      type("s")
      fireEvent.keyDown(searchField(), { key: "Backspace" })
      expect(pill()).toBeTruthy()
      type("")
      fireEvent.keyDown(searchField(), { key: "Backspace" })
      expect(pill()).toBeNull()
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
      expect(screen.getByTestId("search-preview-hint")).toBeTruthy()
    })

    it("goes to everything on the pill, keeping what was typed and the field's focus", async () => {
      renderOverlay({ initialMode: "commands" })
      type("sett")
      fireEvent.click(screen.getByTestId("command-mode-pill"))
      expect(pill()).toBeNull()
      expect(searchField().value).toBe("sett")
      expect(document.activeElement).toBe(searchField())
      await screen.findByTestId("search-row-todo:ABC-123")
    })

    it("opens on everything by default and when asked for it", () => {
      const first = renderOverlay()
      expect(pill()).toBeNull()
      first.unmount()
      renderOverlay({ initialMode: "quick" })
      expect(pill()).toBeNull()
      expect(screen.queryByTestId("command-row-new-chat")).toBeNull()
    })

    it("still takes a typed '>' as the way in, and turns it into the pill", () => {
      renderOverlay()
      type(">")
      expect(pill()).toBeTruthy()
      expect(searchField().value).toBe("")
      expect(screen.getByTestId("command-row-new-chat")).toBeTruthy()
    })

    it("treats a '>' anywhere but the first character as text", async () => {
      renderOverlay()
      type("a > b")
      await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalledWith(expect.objectContaining({ q: "a > b" }), expect.anything()))
      expect(pill()).toBeNull()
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
      type("sett")
      const marks = [...screen.getByTestId("command-row-open-settings").querySelectorAll("mark")].map(node => node.textContent)
      expect(marks.join("")).toBe("Sett")
    })

    it("ranks by match, with a command found by its alias", () => {
      renderOverlay({ initialMode: "commands" })
      type("hotkeys")
      expect(rowIds()).toEqual(["keyboard-shortcuts"])
      type("shortc")
      expect(rowIds()).toEqual(["keyboard-shortcuts"])
    })

    it("says so when nothing matches", () => {
      renderOverlay({ initialMode: "commands" })
      type("zzzzqq")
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
      type("sett")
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
      type("new chat")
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
      type("zzzzqq")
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

  describe("Recently used", () => {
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
      expect(groups).toEqual(["Recently used", "Other commands"])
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
      expect(screen.getAllByTestId("command-group")[0].textContent).toBe("Recently used")
      expect(rowIds()).not.toContain("gone-one")
      expect(screen.getAllByTestId("command-group")[1].textContent).toBe("Other commands")
    })

    it("drops the grouping when a filter is typed", () => {
      localStorage.setItem("hundredfold-command-mru", JSON.stringify(["toggle-sidebar"]))
      renderOverlay({ initialMode: "commands" })
      type("o")
      expect(screen.getAllByTestId("command-group").map(node => node.textContent)).toEqual(["Commands"])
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
