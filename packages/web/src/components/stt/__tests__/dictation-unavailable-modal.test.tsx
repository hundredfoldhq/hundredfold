import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const installVoice = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ api: { installVoice } }))

import { DictationUnavailableModal } from "../dictation-unavailable-modal"

/* The dictation notice is a transient dialog, so it is the app's dialog (research R3): modal, named and described,
 * closed by Escape as every other dialog is. It offers only the step that works for the reason it shows. */

beforeEach(() => { installVoice.mockReset().mockResolvedValue({}) })

const notInstalled = { reason: "Local speech isn't installed yet.", fix: "install" as const }

describe("DictationUnavailableModal", () => {
  it("is the app's dialog, named by its title and described by the reason", async () => {
    render(<DictationUnavailableModal open problem={{ reason: "Voice mode is off.", fix: "voiceOff" }} onClose={vi.fn()} />)
    const dialog = await screen.findByRole("dialog", { name: "Dictation needs voice mode" })
    expect(dialog.getAttribute("data-slot")).toBe("dialog-content")
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("Voice mode is off.")
    // Settings has no switch for voice mode, so nothing sends the reader there.
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.queryByRole("button", { name: /install/i })).toBeNull()
  })

  it("installs local speech from the dialog, and says what to do next", async () => {
    render(<DictationUnavailableModal open problem={notInstalled} onClose={vi.fn()} />)
    fireEvent.click(await screen.findByRole("button", { name: "Install speech" }))

    expect(installVoice).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/Tap the mic again once it has finished/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Install speech" })).toBeNull()
  })

  it("offers another try after a failed install, and says when the gateway refuses it", async () => {
    installVoice.mockRejectedValueOnce(new Error("refused"))
    render(<DictationUnavailableModal open problem={{ reason: "The install failed.", fix: "retry" }} onClose={vi.fn()} />)
    fireEvent.click(await screen.findByRole("button", { name: "Try the install again" }))

    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be started/)
    expect(screen.getByRole("button", { name: "Try the install again" })).toBeTruthy()
  })

  it("closes on Escape and on Close", async () => {
    const onClose = vi.fn()
    render(<DictationUnavailableModal open problem={null} onClose={onClose} />)
    await screen.findByRole("dialog")
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole("button", { name: "Close", hidden: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
