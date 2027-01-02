import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Notices } from "@/components/ui/notices"
import { noticeTitles } from "@/test/notices"
import { isSaving, SaveLink, saveWhileSaying } from "../save-link"

const save = vi.hoisted(() => vi.fn())
vi.mock("@/lib/save-gateway-file", () => ({
  canSaveFiles: () => true,
  saveGatewayFileReport: save,
  shellSavesFiles: () => typeof (window as { __HUNDREDFOLD_NATIVE__?: { saveToDownloads?: unknown } }).__HUNDREDFOLD_NATIVE__?.saveToDownloads === "function",
}))

const file = { url: "/api/files/doc-1", name: "spec.pdf" }

function standalone(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }))
}

beforeEach(() => { render(<Notices />) })

afterEach(() => {
  vi.unstubAllGlobals()
  save.mockReset()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

describe("SaveLink", () => {
  it("is a plain download link in a browser tab, named after the file or the name it is given", () => {
    standalone(false)
    const { rerender } = render(<SaveLink href="/api/files/doc-1?download=1" file={file} label="Download spec.pdf">x</SaveLink>)
    expect(screen.getByRole("link", { name: "Download spec.pdf" }).getAttribute("download")).toBe("spec.pdf")
    rerender(<SaveLink href="https://other.example/a.png" file={null} downloadName="a.png" label="Download a.png">x</SaveLink>)
    expect(screen.getByRole("link", { name: "Download a.png" }).getAttribute("download")).toBe("a.png")
  })

  it("is a Save button in an installed app, and says so when the platform wants a second tap", async () => {
    standalone(true)
    save.mockResolvedValue({ outcome: "retry" })
    render(<SaveLink href="/x" file={file} label="Save spec.pdf">x</SaveLink>)
    expect(screen.queryByRole("link")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf" }))
    await waitFor(() => expect(noticeTitles()).toEqual(["Tap again to save"]))
    expect(save).toHaveBeenCalledWith(file)
  })

  it("names the file, and keeps what was said about one when another is saved", async () => {
    standalone(true)
    save.mockResolvedValue({ outcome: "failed" })
    render(<><SaveLink href="/x" file={file} label="Save spec.pdf">x</SaveLink><SaveLink href="/y" file={{ url: "/api/files/doc-2", name: "plan.pdf" }} label="Save plan.pdf">y</SaveLink></>)
    fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf" }))
    fireEvent.click(screen.getByRole("button", { name: "Save plan.pdf" }))
    await waitFor(() => expect(noticeTitles()).toHaveLength(2))
    expect(screen.getByText("spec.pdf")).toBeTruthy()
    expect(screen.getByText("plan.pdf")).toBeTruthy()
  })

  it("stays silent when the file was shared", async () => {
    standalone(true)
    save.mockResolvedValue({ outcome: "shared" })
    render(<SaveLink href="/x" file={file} label="Save spec.pdf">x</SaveLink>)
    fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf" }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(noticeTitles()).toEqual([])
  })

  const said = { waiting: "Exporting…", tooLarge: "Export it from a computer instead." }

  it("says what to do where it is too large here", async () => {
    save.mockResolvedValue({ outcome: "failed", message: "This is too large to save here", tooLarge: true })
    await act(async () => saveWhileSaying(file, said))
    await waitFor(() => expect(noticeTitles()).toEqual(["Export it from a computer instead."]))
  })

  it("says it is waiting for a save whose button has gone, and starts no second one", async () => {
    let finish: (report: unknown) => void = () => {}
    save.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    act(() => saveWhileSaying(file, said))
    expect(noticeTitles()).toEqual(["Exporting…"])
    expect(isSaving(file)).toBe(true)
    act(() => saveWhileSaying(file, said))
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => finish({ outcome: "failed" }))
    await waitFor(() => expect(noticeTitles()).toEqual(["Couldn't save this file"]))
    expect(isSaving(file)).toBe(false)
  })

  it("offers nothing in an installed app for an address that is not a gateway file", () => {
    standalone(true)
    const { container } = render(<SaveLink href="https://other.example/a.png" file={null} label="Save a.png">x</SaveLink>)
    expect(container.firstChild).toBeNull()
  })

  describe("in the desktop shell", () => {
    const desktop = (platform: "macos" | "windows" | "linux") => {
      standalone(false)
      ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform, saveToDownloads: vi.fn() }
    }

    it.each(["macos", "windows", "linux"] as const)("is a Save to Downloads button on %s, never a link or a share", async (platform) => {
      desktop(platform)
      save.mockResolvedValue({ outcome: "saved", message: "Saved spec.pdf to Downloads" })
      render(<SaveLink href="/api/files/doc-1" file={file} label="Download spec.pdf">x</SaveLink>)
      expect(screen.queryByRole("link")).toBeNull()
      const button = screen.getByRole("button", { name: "Save spec.pdf to Downloads" })
      expect(button.getAttribute("title")).toBe("Save to Downloads")
      fireEvent.click(button)
      await waitFor(() => expect(noticeTitles()).toEqual(["Saved spec.pdf to Downloads"]))
      expect(save).toHaveBeenCalledWith(file)
    })

    it("is busy and disabled until the save ends, so a second click cannot start a parallel download", async () => {
      desktop("macos")
      let finish: (report: unknown) => void = () => {}
      save.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      render(<SaveLink href="/x" file={file} label="Download spec.pdf">x</SaveLink>)
      const button = screen.getByRole("button", { name: "Save spec.pdf to Downloads" })
      fireEvent.click(button)
      expect(button.getAttribute("aria-busy")).toBe("true")
      expect(noticeTitles()).toEqual([])
      expect((button as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(button)
      expect(save).toHaveBeenCalledTimes(1)
      finish({ outcome: "saved", message: "Saved spec.pdf to Downloads" })
      await waitFor(() => expect(noticeTitles()).toEqual(["Saved spec.pdf to Downloads"]))
      expect((button as HTMLButtonElement).disabled).toBe(false)
    })

    it("never stays busy if the save itself rejects", async () => {
      desktop("macos")
      save.mockRejectedValue(new Error("boom"))
      render(<SaveLink href="/x" file={file} label="Download spec.pdf">x</SaveLink>)
      const button = screen.getByRole("button", { name: "Save spec.pdf to Downloads" })
      fireEvent.click(button)
      await waitFor(() => expect(noticeTitles()).toEqual(["Couldn't save this file"]))
      expect((button as HTMLButtonElement).disabled).toBe(false)
    })

    it("says why a save failed", async () => {
      desktop("macos")
      save.mockResolvedValue({ outcome: "failed", message: "Couldn't find your Downloads folder" })
      render(<SaveLink href="/x" file={file} label="Download spec.pdf">x</SaveLink>)
      fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf to Downloads" }))
      await waitFor(() => expect(noticeTitles()).toEqual(["Couldn't find your Downloads folder"]))
    })

    it("keeps a phone shell's label and says nothing of Downloads", () => {
      standalone(false)
      ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform: "ios" }
      render(<SaveLink href="/x" file={file} label="Download spec.pdf">x</SaveLink>)
      expect(screen.getByRole("button", { name: "Download spec.pdf" }).getAttribute("title")).toBeNull()
    })
  })
})
