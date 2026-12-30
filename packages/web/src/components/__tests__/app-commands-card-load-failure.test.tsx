import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetCommandRegistry, runCommand } from "@/lib/commands/registry"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"
import { closeShortcutOverlay, isShortcutOverlayOpen } from "@/lib/shortcut-overlay-store"
import { AppCommands } from "../app-commands"
import { SearchOverlayProvider } from "../search-overlay-context"

/* The keyboard shortcuts card is a chunk of its own, fetched when it is asked for. */

vi.mock("@/components/chat/shortcut-overlay", () => {
  throw new Error("Failed to fetch dynamically imported module")
})

const notice = vi.fn()

beforeEach(() => {
  resetCommandRegistry()
  closeShortcutOverlay()
  notice.mockReset()
  registerNoticeSink(notice)
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  clearNoticeSink()
  closeShortcutOverlay()
  vi.restoreAllMocks()
})

describe("the keyboard shortcuts card when it cannot be fetched", () => {
  it("keeps the page, says so each time it is asked for, and leaves itself closed", async () => {
    render(
      <SearchOverlayProvider>
        <AppCommands />
        <p>the page</p>
      </SearchOverlayProvider>,
    )

    act(() => { runCommand("keyboard-shortcuts") })
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    expect(notice).toHaveBeenLastCalledWith({ title: "The keyboard shortcuts card couldn't load. Reload the page and try again.", level: "error" })
    expect(isShortcutOverlayOpen()).toBe(false)

    act(() => { runCommand("keyboard-shortcuts") })
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2))
    expect(screen.getByText("the page")).toBeTruthy()
  })
})
