import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { DictationUnavailableModal } from "../dictation-unavailable-modal"

/* The dictation notice is a transient dialog, so it is the app's dialog (research R3): modal, named and described,
 * closed by Escape as every other dialog is. */

describe("DictationUnavailableModal", () => {
  it("is the app's dialog, named by its title and described by the reason", async () => {
    render(
      <MemoryRouter>
        <DictationUnavailableModal open reason="The speech engine is off." onClose={vi.fn()} />
      </MemoryRouter>,
    )
    const dialog = await screen.findByRole("dialog", { name: "Dictation needs voice mode" })
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content")
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy()
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("The speech engine is off.")
    expect(screen.getByRole("link", { name: "Open settings" }).getAttribute("href")).toBe("/settings")
  })

  it("closes on Escape and on Close", async () => {
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <DictationUnavailableModal open reason={null} onClose={onClose} />
      </MemoryRouter>,
    )
    await screen.findByRole("dialog", { name: "Dictation needs voice mode" })
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole("button", { name: "Close", hidden: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
