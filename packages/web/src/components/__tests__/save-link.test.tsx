import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { SaveLink } from "../save-link"

const save = vi.hoisted(() => vi.fn())
vi.mock("@/lib/save-gateway-file", () => ({ canSaveFiles: () => true, saveGatewayFile: save }))

const file = { url: "/api/files/doc-1", name: "spec.pdf" }

function standalone(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }))
}

afterEach(() => { vi.unstubAllGlobals(); save.mockReset() })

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
    save.mockResolvedValue("retry")
    render(<SaveLink href="/x" file={file} label="Save spec.pdf">x</SaveLink>)
    expect(screen.queryByRole("link")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf" }))
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Tap again to save"))
    expect(save).toHaveBeenCalledWith(file)
  })

  it("stays silent when the file was shared", async () => {
    standalone(true)
    save.mockResolvedValue("shared")
    render(<SaveLink href="/x" file={file} label="Save spec.pdf">x</SaveLink>)
    fireEvent.click(screen.getByRole("button", { name: "Save spec.pdf" }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("offers nothing in an installed app for an address that is not a gateway file", () => {
    standalone(true)
    const { container } = render(<SaveLink href="https://other.example/a.png" file={null} label="Save a.png">x</SaveLink>)
    expect(container.firstChild).toBeNull()
  })
})
