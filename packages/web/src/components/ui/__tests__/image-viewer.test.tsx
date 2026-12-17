import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { ImageViewer, ImageZoomControls, type ImageViewerHandle } from "../image-viewer"

const handle = (): ImageViewerHandle => ({ zoomIn: vi.fn(), zoomOut: vi.fn(), fit: vi.fn(), actualSize: vi.fn(), actualScale: () => 4, toggle: vi.fn() })

describe("ImageViewer", () => {
  it("shows the picture as an <img> in a stage the reader can focus", async () => {
    render(<ImageViewer src="/pic.svg" alt="pic.svg" keys="element" label="pic.svg, zoom with + and -" imageTestId="pic" />)
    const image = (await screen.findByTestId("pic")) as HTMLImageElement
    expect(image.tagName).toBe("IMG")
    expect(image.getAttribute("src")).toBe("/pic.svg")
    expect(screen.getByRole("group", { name: "pic.svg, zoom with + and -" }).getAttribute("tabindex")).toBe("0")
    expect(document.querySelector("iframe, object, embed")).toBeNull()
  })

  it("hands its controls to the caller, and reports the zoom as it changes", async () => {
    let controls: ImageViewerHandle | null = null
    const zooms: number[] = []
    render(<ImageViewer src="/pic.png" alt="pic" keys="element" imageTestId="pic" handleRef={(next) => { controls = next }} onScaleChange={(zoom) => zooms.push(zoom)} />)
    const image = await screen.findByTestId("pic")
    await waitFor(() => expect(controls).not.toBeNull())
    controls!.zoomIn()
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    expect(zooms.at(-1)).toBe(1.5)
    controls!.fit()
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
  })

  it("tells the caller once, as for a picture that failed to load, when the viewer code cannot be fetched", async () => {
    vi.resetModules()
    vi.doMock("../image-viewer-stage", () => { throw new Error("Failed to fetch dynamically imported module") })
    const { ImageViewer: Isolated } = await import("../image-viewer")
    const onError = vi.fn()
    render(<Isolated src="/pic.png" alt="pic" keys="element" onError={onError} />)
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    vi.doUnmock("../image-viewer-stage")
    vi.resetModules()
  })

  it("reports a picture that fails to load", async () => {
    const onError = vi.fn()
    render(<ImageViewer src="/missing.png" alt="missing" keys="element" imageTestId="pic" onError={onError} />)
    fireEvent.error(await screen.findByTestId("pic"))
    expect(onError).toHaveBeenCalledTimes(1)
  })
})

describe("ImageZoomControls", () => {
  it("is disabled until the viewer code has loaded", () => {
    render(<ImageZoomControls handle={null} zoom={1} testIdPrefix="t" />)
    for (const name of ["Zoom out", "Zoom in", "Fit to window", "Actual size"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("calls the handle, and leaves zoom out and fit off at fit", () => {
    const controls = handle()
    const { rerender } = render(<ImageZoomControls handle={controls} zoom={1} testIdPrefix="t" />)
    expect((screen.getByRole("button", { name: "Zoom out" }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole("button", { name: "Fit to window" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }))
    fireEvent.click(screen.getByRole("button", { name: "Actual size" }))
    expect(controls.zoomIn).toHaveBeenCalledTimes(1)
    expect(controls.actualSize).toHaveBeenCalledTimes(1)

    rerender(<ImageZoomControls handle={controls} zoom={2} testIdPrefix="t" />)
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }))
    fireEvent.click(screen.getByRole("button", { name: "Fit to window" }))
    expect(controls.zoomOut).toHaveBeenCalledTimes(1)
    expect(controls.fit).toHaveBeenCalledTimes(1)
  })

  it("draws actual size as 1:1, with a tooltip, and says when it is on", () => {
    const controls = handle()
    const { rerender } = render(<ImageZoomControls handle={controls} zoom={1} actualScale={4} testIdPrefix="t" />)
    const button = screen.getByRole("button", { name: "Actual size" }) as HTMLButtonElement
    expect(button.textContent).toBe("1:1")
    expect(button.title).toBe("Actual size (1:1)")
    expect(button.getAttribute("aria-pressed")).toBe("false")
    expect(button.disabled).toBe(false)

    rerender(<ImageZoomControls handle={controls} zoom={4} actualScale={4} testIdPrefix="t" />)
    expect(button.getAttribute("aria-pressed")).toBe("true")
    expect(button.title).toBe("Back to fit")
    fireEvent.click(button)
    expect(controls.actualSize).toHaveBeenCalledTimes(1)
  })

  it("turns actual size off for a picture already shown at its own size, and says why", () => {
    render(<ImageZoomControls handle={handle()} zoom={1} actualScale={1} testIdPrefix="t" />)
    const button = screen.getByRole("button", { name: "Actual size" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toBe("Already shown at its own size")
  })

  it("is a labelled toolbar", () => {
    render(<ImageZoomControls handle={handle()} zoom={1} testIdPrefix="t" />)
    expect(screen.getByRole("toolbar", { name: "Zoom" })).toBeTruthy()
  })
})
