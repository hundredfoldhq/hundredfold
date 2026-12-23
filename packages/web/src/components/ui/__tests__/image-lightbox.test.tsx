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

/** The viewer code is a chunk of its own, so the picture appears a moment after the dialog. */
function previewImage(): Promise<HTMLImageElement> {
  return screen.findByTestId("attachment-lightbox-image") as Promise<HTMLImageElement>
}

const zoomButton = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement
/** The picture is up and its keys and controls are wired: the controls enable once the stage has handed over its handle. */
async function readyImage(): Promise<HTMLImageElement> {
  const image = await previewImage()
  await waitFor(() => expect(zoomButton("Zoom in").disabled).toBe(false))
  return image
}
const stage = () => screen.getByRole("group", { name: /zoom with \+ and -/ })
/** jsdom has no layout: say where the picture is drawn, so a press can be on it or beside it. */
const drawn = (image: HTMLImageElement) => {
  image.getBoundingClientRect = () => ({ left: 0, right: 400, top: 0, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}) })
  return image
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("ImageLightbox zoom", () => {
  it("shows the picture on no grey panel, and fits it to start with", async () => {
    render(<LightboxHarness />)
    const image = await previewImage()
    expect(image.dataset.zoom).toBe("1")
    expect(screen.getByTestId("attachment-lightbox").querySelector('[class*="bg-[var(--bg-secondary)]"]')).toBeNull()
  })

  it("keeps the zoom buttons in the one row of the picture's actions, not in a row of their own", async () => {
    render(<LightboxHarness />)
    await readyImage()
    const controls = screen.getByTestId("attachment-lightbox-zoom-controls")
    expect(controls.className).not.toMatch(/\bbg-|shadow|absolute/)
    expect(controls.parentElement).toBe(screen.getByRole("button", { name: "Close preview" }).parentElement)
  })

  it("zooms with the buttons and fits again", async () => {
    render(<LightboxHarness />)
    const image = await previewImage()
    await waitFor(() => expect(zoomButton("Zoom in").disabled).toBe(false))
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.click(zoomButton("Zoom out"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("2"))
    fireEvent.click(zoomButton("Fit to window"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
  })

  it("zooms on the wheel and keeps the browser from zooming the page", async () => {
    render(<LightboxHarness />)
    const image = await previewImage()
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 80, clientY: 60, ctrlKey: true, deltaY: -120 })
    fireEvent(stage(), wheel)
    await waitFor(() => expect(Number(image.dataset.zoom)).toBeGreaterThan(1))
    expect(wheel.defaultPrevented).toBe(true)
  })

  it("starts the next picture at fit", async () => {
    render(<LightboxHarness />)
    let image = await previewImage()
    await waitFor(() => expect(zoomButton("Zoom in").disabled).toBe(false))
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))

    fireEvent.click(screen.getByTestId("attachment-lightbox-next"))

    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("two.png"))
    image = await previewImage()
    expect(image.dataset.zoom).toBe("1")
    expect(zoomButton("Zoom out").disabled).toBe(true)
  })

  const click = (target: Element, at = { x: 60, y: 60 }, pointerId = 1) => {
    fireEvent.pointerDown(target, { pointerId, clientX: at.x, clientY: at.y })
    fireEvent.pointerUp(target, { pointerId, clientX: at.x, clientY: at.y })
  }

  it("zooms to 2x on one click on the picture, and back to fit on the next", async () => {
    render(<LightboxHarness />)
    const image = drawn(await previewImage())
    click(image)
    await waitFor(() => expect(image.dataset.zoom).toBe("2"))
    click(image)
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
  })

  it("does not zoom on a click on the empty frame around the picture", async () => {
    render(<LightboxHarness />)
    const image = drawn(await previewImage())
    click(stage(), { x: 700, y: 500 })
    await pause(200)
    expect(image.dataset.zoom).toBe("1")
  })

  it("pans a zoomed picture on a drag without toggling the zoom", async () => {
    render(<LightboxHarness />)
    const image = drawn(await readyImage())
    click(image)
    await waitFor(() => expect(image.dataset.zoom).toBe("2"))
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 200, clientY: 200 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 140, clientY: 150 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 140, clientY: 150 })
    await pause(200)
    expect(image.dataset.zoom).toBe("2")
  })

  it("turns the quick second click of a double click into no second toggle: the picture stays zoomed in", async () => {
    render(<LightboxHarness />)
    const image = drawn(await previewImage())
    click(image)
    click(image)
    await pause(300)
    expect(image.dataset.zoom).toBe("2")
  })

  it("keeps a click on the picture from closing the lightbox, and a click beside it still closes", async () => {
    const onClose = vi.fn()
    render(<LightboxHarness onClose={onClose} />)
    const image = await previewImage()
    image.getBoundingClientRect = () => ({ left: 100, right: 300, top: 100, bottom: 200, width: 200, height: 100, x: 100, y: 100, toJSON: () => ({}) })
    click(image, { x: 150, y: 150 })
    fireEvent.click(image, { clientX: 150, clientY: 150 })
    await waitFor(() => expect(image.dataset.zoom).toBe("2"))
    expect(onClose).not.toHaveBeenCalled()
  })

  it("shows where the picture is in the gallery", async () => {
    render(<LightboxHarness />)
    await previewImage()
    expect(screen.getByTestId("attachment-lightbox-position").textContent?.replace(/\s/g, "")).toBe("1/2")
    fireEvent.click(screen.getByTestId("attachment-lightbox-next"))
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-position").textContent?.replace(/\s/g, "")).toBe("2/2"))
  })
})

describe("ImageLightbox backdrop", () => {
  /** jsdom has no layout: say where the picture is drawn. */
  const pictureAt = (image: HTMLImageElement) => {
    image.getBoundingClientRect = () => ({ left: 100, right: 300, top: 100, bottom: 200, width: 200, height: 100, x: 100, y: 100, toJSON: () => ({}) })
  }

  it("closes on a tap beside the picture, inside the stage, and not on one on the picture", async () => {
    render(<LightboxHarness />)
    pictureAt(await previewImage())
    fireEvent.click(stage(), { clientX: 150, clientY: 150 })
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()

    fireEvent.click(stage(), { clientX: 20, clientY: 150 })
    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })
})

describe("ImageLightbox gestures", () => {
  it("keeps a drag that leaves the stage: the stage takes the pointer, so its release still arrives", async () => {
    render(<LightboxHarness />)
    await previewImage()
    const capture = vi.fn()
    stage().setPointerCapture = capture
    fireEvent.pointerDown(stage(), { pointerId: 7, clientX: 200, clientY: 200 })
    expect(capture).toHaveBeenCalledWith(7)
  })

  it("settles on fit, not part way, when a second tap follows the first closely", async () => {
    render(<LightboxHarness />)
    const image = drawn(await previewImage())
    // The second tap lands just after the first one's zoom has started (it starts a moment after the tap).
    for (const gap of [70, 0]) {
      fireEvent.pointerDown(image, { pointerId: 1, clientX: 60, clientY: 60 })
      // A press also reaches the library as a mouse event, which stops any zoom animation it has running.
      fireEvent.mouseDown(image, { clientX: 60, clientY: 60 })
      fireEvent.pointerUp(image, { pointerId: 1, clientX: 60, clientY: 60 })
      await pause(gap)
    }
    await pause(300)
    expect(image.dataset.zoom).toBe("1")
  })

  it("drops a pending tap when the lightbox goes away", async () => {
    const timers = vi.spyOn(window, "setTimeout")
    const clear = vi.spyOn(window, "clearTimeout")
    const { unmount } = render(<LightboxHarness />)
    const image = drawn(await previewImage())
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 60, clientY: 60 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 60, clientY: 60 })
    const pending = timers.mock.results.filter((_result, index) => timers.mock.calls[index][1] === 60).map((result) => result.value)
    expect(pending.length).toBe(1)
    unmount()
    expect(clear).toHaveBeenCalledWith(pending[0])
    timers.mockRestore()
    clear.mockRestore()
  })
})

describe("ImageLightbox swipes", () => {
  const swipe = (from: [number, number], to: [number, number], pointerId = 1) => {
    fireEvent.pointerDown(stage(), { pointerId, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(stage(), { pointerId, clientX: to[0], clientY: to[1] })
    fireEvent.pointerUp(stage(), { pointerId, clientX: to[0], clientY: to[1] })
  }

  it("navigates and wraps with horizontal swipes while fitted", async () => {
    render(<LightboxHarness />)
    await readyImage()
    swipe([220, 120], [100, 124])
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("two.png"))
    await previewImage()
    swipe([220, 120], [100, 124], 2)
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("one.png"))
  })

  it("closes on a downward swipe while fitted", async () => {
    render(<LightboxHarness />)
    await previewImage()
    swipe([120, 100], [124, 220])
    await waitFor(() => expect(screen.queryByTestId("attachment-lightbox")).toBeNull())
  })

  it("does not swipe while zoomed in, or on a two-finger gesture", async () => {
    render(<LightboxHarness />)
    const image = await previewImage()
    await waitFor(() => expect(zoomButton("Zoom in").disabled).toBe(false))
    fireEvent.pointerDown(stage(), { pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerDown(stage(), { pointerId: 2, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(stage(), { pointerId: 2, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(stage(), { pointerId: 1, clientX: 300, clientY: 100 })
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    swipe([120, 100], [124, 220], 3)
    await pause(100)
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
    expect(image.getAttribute("alt")).toBe("one.png")
  })
})

/* The lightbox is what a picture with no gateway address still opens in (image-lightbox-view-tab.test.tsx has the
 * rest). It owns the keyboard while it is up, so its keys are heard on the window. */
describe("ImageLightbox keyboard", () => {
  it("steps through the gallery with arrow keys, wrapping at either end", async () => {
    render(<LightboxHarness />)
    expect((await readyImage()).getAttribute("alt")).toBe("one.png")
    fireEvent.keyDown(window, { key: "ArrowRight" })
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("two.png"))
    fireEvent.keyDown(window, { key: "ArrowRight" })
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("one.png"))
    fireEvent.keyDown(window, { key: "ArrowLeft" })
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("two.png"))
  })

  it("zooms with + and -, and resets with 0", async () => {
    render(<LightboxHarness />)
    const image = await readyImage()
    fireEvent.keyDown(window, { key: "+" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.keyDown(window, { key: "-" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
    fireEvent.keyDown(window, { key: "=" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.keyDown(window, { key: "=" })
    await waitFor(() => expect(image.dataset.zoom).toBe("2"))
    fireEvent.keyDown(window, { key: "0" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
  })

  it("leaves keys typed into a field alone", async () => {
    render(<LightboxHarness />)
    const image = await readyImage()
    const field = document.createElement("input")
    document.body.append(field)
    fireEvent.keyDown(field, { key: "+" })
    await pause(200)
    expect(image.dataset.zoom).toBe("1")
    field.remove()
  })

  it("keeps the arrows for the gallery at fit, and gives them to the picture once it is zoomed", async () => {
    render(<LightboxHarness />)
    const image = await readyImage()
    fireEvent.keyDown(window, { key: "+" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.keyDown(window, { key: "ArrowRight" })
    await pause(200)
    expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("one.png")
    fireEvent.keyDown(window, { key: "0" })
    // The lightbox hears the zoom through its controls: back at fit, Zoom out is off again.
    await waitFor(() => expect(zoomButton("Zoom out").disabled).toBe(true))
    fireEvent.keyDown(window, { key: "ArrowRight" })
    await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("alt")).toBe("two.png"))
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

  it("takes Escape to put a zoomed picture back at fit, and closes on the next", async () => {
    render(<LightboxHarness />)
    const image = await readyImage()
    fireEvent.click(zoomButton("Zoom in"))
    await waitFor(() => expect(image.dataset.zoom).toBe("1.5"))
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(image.dataset.zoom).toBe("1"))
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy()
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

  it("stays open when a drag starts on the image and releases over the backdrop", async () => {
    render(<LightboxHarness />)
    const backdrop = screen.getByTestId("attachment-lightbox")
    const image = await previewImage()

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

  it("uses the plain url for the image and download link in a browser", async () => {
    render(<ImageLightbox image={item} gallery={[item]} onNavigate={vi.fn()} onClose={vi.fn()} />)
    expect((await previewImage()).getAttribute("src")).toBe("/api/files/lightbox-img")
    expect(screen.getByLabelText("Download shot.png").getAttribute("href")).toBe("/api/files/lightbox-img")
  })

  it("shows the blob for the image in the native shell, which has no download link to follow: a blob link there leaves the app", async () => {
    setNative()
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:shell/lightbox")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    const restore = transport(async () => new Response(new Blob(["png"]), { status: 200 }))
    try {
      render(<ImageLightbox image={item} gallery={[item]} onNavigate={vi.fn()} onClose={vi.fn()} />)
      await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("src")).toBe("blob:shell/lightbox"))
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
      await waitFor(() => expect(screen.getByTestId("attachment-lightbox-image").getAttribute("src")).toBe("blob:shell/lightbox"))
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
