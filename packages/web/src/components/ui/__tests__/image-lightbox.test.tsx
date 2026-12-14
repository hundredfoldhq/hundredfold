import "@/test/preload-dialogs"
import { useState } from "react"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ImageLightbox, type ImageLightboxItem } from "../image-lightbox"
import { installGatewayTransport } from "@/lib/gateway-transport"

const gallery: ImageLightboxItem[] = [
  { id: "one", url: "/images/one.png", name: "one.png" },
  { id: "two", url: "/images/two.png", name: "two.png" },
]

function LightboxHarness({ onClose = vi.fn() }: { onClose?: () => void }) {
  const [open, setOpen] = useState(true)
  const [image, setImage] = useState(gallery[0])
  if (!open) return null
  return (
    <ImageLightbox
      image={image}
      gallery={gallery}
      onNavigate={setImage}
      onClose={() => {
        setOpen(false)
        onClose()
      }}
    />
  )
}

function previewImage(): HTMLImageElement {
  return screen.getByTestId("attachment-lightbox-image") as HTMLImageElement
}

describe("ImageLightbox gestures", () => {
  it("pinches between 1x and 4x as two pointers move apart and together", () => {
    render(<LightboxHarness />)
    const image = previewImage()
    expect(image.style.touchAction).toBe("none")
    image.setPointerCapture = () => { throw new DOMException("Synthetic pointer") }

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerDown(image, { pointerId: 2, clientX: 100, clientY: 0 })
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 200, clientY: 0 })
    expect(Number(image.dataset.zoom)).toBeGreaterThan(1)

    fireEvent.pointerMove(image, { pointerId: 2, clientX: 50, clientY: 0 })
    expect(image.dataset.zoom).toBe("1")

    fireEvent.pointerMove(image, { pointerId: 2, clientX: 1000, clientY: 0 })
    expect(image.dataset.zoom).toBe("4")
  })

  it("handles ctrl-wheel zoom without allowing browser page zoom", () => {
    render(<LightboxHarness />)
    const image = previewImage()
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 80,
      clientY: 60,
      ctrlKey: true,
      deltaY: -120,
    })

    fireEvent(image, wheel)

    expect(Number(image.dataset.zoom)).toBeGreaterThan(1)
    expect(wheel.defaultPrevented).toBe(true)
  })

  it("resets zoom and pan when navigating to another image", () => {
    render(<LightboxHarness />)
    let image = previewImage()
    fireEvent.click(screen.getByTestId("attachment-lightbox-zoom"))
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 20, clientY: 30 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 45, clientY: 65 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 45, clientY: 65 })
    expect(image.style.transform).toContain("translate(25px, 35px)")

    fireEvent.click(screen.getByTestId("attachment-lightbox-next"))

    image = previewImage()
    expect(image.getAttribute("alt")).toBe("two.png")
    expect(image.dataset.zoom).toBe("1")
    expect(image.style.transform).toContain("translate(0px, 0px)")
  })

  it("navigates and wraps with horizontal swipes while fitted", () => {
    render(<LightboxHarness />)
    let image = previewImage()

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 220, clientY: 120 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 100, clientY: 124 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 100, clientY: 124 })
    image = previewImage()
    expect(image.getAttribute("alt")).toBe("two.png")

    fireEvent.pointerDown(image, { pointerId: 2, clientX: 220, clientY: 120 })
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 100, clientY: 124 })
    fireEvent.pointerUp(image, { pointerId: 2, clientX: 100, clientY: 124 })
    expect(previewImage().getAttribute("alt")).toBe("one.png")
  })

  it("closes on a downward swipe while fitted", async () => {
    render(<LightboxHarness />)
    const image = previewImage()

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 120, clientY: 100 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 124, clientY: 220 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 124, clientY: 220 })

    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })

  it("pans instead of closing on the same downward drag while zoomed", () => {
    render(<LightboxHarness />)
    fireEvent.click(screen.getByTestId("attachment-lightbox-zoom"))
    const image = previewImage()

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 120, clientY: 100 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 124, clientY: 220 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 124, clientY: 220 })

    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
    expect(image.style.transform).toContain("translate(4px, 120px)")
  })
})

/* The lightbox is what a picture with no gateway address still opens in (image-lightbox-view-tab.test.tsx has the
 * rest): its keyboard stays as it was. */
describe("ImageLightbox keyboard", () => {
  it("steps through the gallery with arrow keys, wrapping at either end", () => {
    render(<LightboxHarness />)
    expect(previewImage().getAttribute("alt")).toBe("one.png")
    fireEvent.keyDown(window, { key: "ArrowRight" })
    expect(previewImage().getAttribute("alt")).toBe("two.png")
    fireEvent.keyDown(window, { key: "ArrowRight" })
    expect(previewImage().getAttribute("alt")).toBe("one.png")
    fireEvent.keyDown(window, { key: "ArrowLeft" })
    expect(previewImage().getAttribute("alt")).toBe("two.png")
  })

  it("zooms with + and -, and resets with 0", () => {
    render(<LightboxHarness />)
    const image = previewImage()
    fireEvent.keyDown(window, { key: "+" })
    expect(image.dataset.zoom).toBe("1.5")
    fireEvent.keyDown(window, { key: "-" })
    expect(image.dataset.zoom).toBe("1")
    fireEvent.doubleClick(image)
    expect(image.dataset.zoom).toBe("2")
    fireEvent.keyDown(window, { key: "0" })
    expect(image.dataset.zoom).toBe("1")
  })
})

describe("ImageLightbox close controls", () => {
  it("unmounts from the close button", async () => {
    render(<LightboxHarness />)
    fireEvent.click(screen.getByLabelText("Close preview"))
    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })

  it("unmounts from Escape", async () => {
    render(<LightboxHarness />)
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })

  it("unmounts from a completed backdrop click, not from the press alone", async () => {
    render(<LightboxHarness />)
    const backdrop = screen.getByTestId("attachment-lightbox")

    fireEvent.pointerDown(backdrop, { pointerId: 1 })
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()

    fireEvent.click(backdrop)
    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })

  it("stays open when a drag starts on the image and releases over the backdrop", () => {
    render(<LightboxHarness />)
    const backdrop = screen.getByTestId("attachment-lightbox")
    const image = previewImage()

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 120, clientY: 100 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 138, clientY: 108 })
    fireEvent.click(backdrop)

    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
  })
})


/* A gateway picture outside any router has no viewer to open in (a transcript preview, a test harness): it keeps the
 * lightbox, which reads its bytes the way the viewer would. */
describe("ImageLightbox gateway media", () => {
  const item: ImageLightboxItem = { id: "lb", url: "/api/files/lightbox-img", name: "shot.png" }
  const setNative = () => { (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {} }
  const transport = (request: (path: string) => Promise<Response>) => installGatewayTransport({
    profile: { id: "native:https://gw.example", origin: "https://gw.example" },
    httpUrl: (path: string) => `https://gw.example${path}`,
    socketUrl: (path: string) => `wss://gw.example${path}`,
    openSocket: vi.fn(),
    request,
    navigate: vi.fn(),
  })

  afterEach(() => {
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  it("uses the plain url for the image and download link in a browser", () => {
    render(<ImageLightbox image={item} gallery={[item]} onNavigate={vi.fn()} onClose={vi.fn()} />)
    expect(previewImage().getAttribute("src")).toBe("/api/files/lightbox-img")
    expect(screen.getByLabelText("Download shot.png").getAttribute("href")).toBe("/api/files/lightbox-img")
  })

  it("shows the blob for the image in the native shell, which has no download link to follow: a blob link there leaves the app", async () => {
    setNative()
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:shell/lightbox")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    const restore = transport(async () => new Response(new Blob(["png"]), { status: 200 }))
    try {
      render(<ImageLightbox image={item} gallery={[item]} onNavigate={vi.fn()} onClose={vi.fn()} />)
      await waitFor(() => expect(previewImage().getAttribute("src")).toBe("blob:shell/lightbox"))
      expect(screen.queryByLabelText("Download shot.png")).toBeNull()
    } finally {
      restore()
    }
  })

  it("in the native shell offers Save through the platform's share sheet where it can share files", async () => {
    setNative()
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, "share", { value: share, configurable: true })
    Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true })
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:shell/lightbox")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    const restore = transport(async () => new Response(new Blob(["png"], { type: "image/png" }), { status: 200 }))
    try {
      render(<ImageLightbox image={item} gallery={[item]} onNavigate={vi.fn()} onClose={vi.fn()} />)
      await waitFor(() => expect(previewImage().getAttribute("src")).toBe("blob:shell/lightbox"))
      const save = screen.getByLabelText("Download shot.png")
      expect(save.tagName).toBe("BUTTON")
      fireEvent.click(save)
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
      const shared = (share.mock.calls[0] as unknown as [{ files: File[] }])[0]
      expect(shared.files[0].name).toBe("shot.png")
    } finally {
      restore()
      Reflect.deleteProperty(navigator, "share")
      Reflect.deleteProperty(navigator, "canShare")
    }
  })

  it("calls onError exactly once when the native fetch fails", async () => {
    setNative()
    const onError = vi.fn()
    const broken: ImageLightboxItem = { id: "broken", url: "/api/files/lightbox-broken", name: "broken.png" }
    const restore = transport(async () => new Response("nope", { status: 500 }))
    try {
      const { rerender } = render(<ImageLightbox image={broken} gallery={[broken]} onNavigate={vi.fn()} onClose={vi.fn()} onError={onError} />)
      await waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
      rerender(<ImageLightbox image={broken} gallery={[broken]} onNavigate={vi.fn()} onClose={vi.fn()} onError={onError} />)
      expect(onError).toHaveBeenCalledTimes(1)
    } finally {
      restore()
    }
  })
})
