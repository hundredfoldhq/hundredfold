import "@/test/preload-dialogs"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { ViewTabOpenContext, type OpenViewTab } from "@/components/chat/file-open-context"
import { galleryOf } from "@/lib/gateway-gallery"
import { PdfSourceError } from "@/lib/pdf/pdf-failure"
import { clearThumbnailCache, thumbnailCacheSize } from "@/lib/pdf/pdf-thumbnail-cache"
import { AttachmentsSection } from "../task-page/attachments"

/* A PDF in the Files tab is previewed by its first page, drawn by the client: its card shows the file-type face while the
 * page loads, the page itself once drawn, and keeps the file-type face when it cannot be drawn. It starts only when the card
 * is near the screen. The drawing itself is tested in lib/pdf. */

vi.mock("@/hooks/use-todo-capabilities", () => ({ useTodoCapabilities: () => ({ attach: true, operatorControls: true }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}` } }
})

const renderer = vi.hoisted(() => ({ pdfThumbnail: vi.fn() }))
vi.mock("@/lib/pdf/pdf-thumbnail", () => ({ pdfThumbnail: renderer.pdfThumbnail }))

function wire(id: string, filename: string, mime: string, extra: Partial<WorkItemAttachmentWire> = {}): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-1", commentId: null, filename, mime, bytes: 123_456, sha256: "0".repeat(64),
    storagePath: "/x", uploadedBy: "operator", createdAt: "2026-01-01T00:00:00.000Z", supersededBy: null, ...extra,
  }
}
const doc = wire("wia_000000000001", "plan.pdf", "application/pdf")
const other = wire("wia_000000000002", "scan.pdf", "application/pdf")
const shot = wire("wia_000000000003", "shot.png", "image/png")
const urlOf = (item: WorkItemAttachmentWire) => `/api/work-items/TSK-1/attachments/${item.id}`

/** An IntersectionObserver the test drives: a tile is on screen when the test says so. */
interface Watching { element: Element; options: IntersectionObserverInit | undefined; callback: IntersectionObserverCallback; disconnected: boolean }
const watching: Watching[] = []
class FakeObserver {
  private readonly mine: Watching[] = []
  constructor(private readonly callback: IntersectionObserverCallback, private readonly options?: IntersectionObserverInit) {}
  observe(element: Element) {
    const entry = { element, options: this.options, callback: this.callback, disconnected: false }
    this.mine.push(entry)
    watching.push(entry)
  }
  disconnect() { this.mine.forEach((entry) => { entry.disconnected = true }) }
  unobserve() {}
  takeRecords() { return [] }
}
function sight(element: Element, isIntersecting: boolean) {
  const entry = watching.filter((candidate) => candidate.element === element && !candidate.disconnected).at(-1)
  expect(entry, "the tile is being watched").toBeDefined()
  act(() => entry!.callback([{ isIntersecting, target: element } as IntersectionObserverEntry], {} as IntersectionObserver))
}

const flush = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)) })

function showFiles(attachments: WorkItemAttachmentWire[], layout: OpenViewTab | null = null) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  return render(
    <MemoryRouter>
      <ViewTabOpenContext.Provider value={layout}>
        <AttachmentsSection attachments={attachments} onUpload={vi.fn()} onRemove={vi.fn()} />
      </ViewTabOpenContext.Provider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  watching.length = 0
  clearThumbnailCache()
  renderer.pdfThumbnail.mockReset()
  vi.stubGlobal("IntersectionObserver", FakeObserver)
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const card = (item: WorkItemAttachmentWire) => screen.getByTestId(`attachment-row-${item.id}`)
const pageOf = (item: WorkItemAttachmentWire) => screen.queryByTestId(`attachment-pdf-thumb-${item.id}`)

describe("a PDF's card", () => {
  it("shows the file-type face and draws nothing until the card is near the screen", () => {
    showFiles([doc, shot])
    // The type icon is the card's middle element, and the link over the face is empty (so it is not drawn twice).
    const link = within(card(doc)).getByTestId(`attachment-chip-${doc.id}`)
    expect(link.querySelector("svg")).toBeNull()
    expect(link.hasAttribute("data-file-card-open")).toBe(true)
    expect(card(doc).querySelectorAll("svg:not(button svg):not(a svg)").length).toBeGreaterThan(0)
    expect(screen.queryByTestId(`attachment-window-${doc.id}`)).toBeNull()
    expect(pageOf(doc)).toBeNull()
    expect(screen.queryByTestId(`attachment-tile-${doc.id}`)).toBeNull()
    expect(renderer.pdfThumbnail).not.toHaveBeenCalled()
    // The PDF's card is watched, with a margin so the page is ready as it scrolls in; the picture's tile is not a PDF.
    expect(watching.map((entry) => [entry.element, entry.options])).toEqual([[card(doc), { rootMargin: "200px" }]])
  })

  it("asks for page 1 by the attachment's address and size, with no range support assumed, when the card comes near", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    showFiles([doc])
    sight(card(doc), true)
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    const [source, width, signal] = renderer.pdfThumbnail.mock.calls[0]
    expect(source).toEqual({ url: urlOf(doc), size: 123_456, ranges: null })
    // A card that cannot be measured (jsdom) is drawn at a desktop column's width.
    expect(width).toBe(640)
    expect(signal.aborted).toBe(false)
    const image = pageOf(doc)!
    expect(image.getAttribute("src")).toBe("blob:page-1")
    // The top of page 1, filling the card the way a document thumbnail reads.
    expect(image.className).toContain("object-cover")
    expect(image.className).toContain("object-top")
    expect(image.className).toContain("h-full")
    expect(image.getAttribute("alt")).toBe("")
    // A drawn page is a picture like any other: white title on the band, the window between the bands, no type icon,
    // picture-style buttons, and the page link takes the card's focus ring.
    expect(screen.getByTestId(`attachment-title-${doc.id}`).className).toContain("text-white")
    expect(screen.getByTestId(`attachment-window-${doc.id}`)).toBeTruthy()
    expect(card(doc).querySelectorAll("svg:not(button svg):not(a svg)").length).toBe(0)
    expect(screen.getByTestId(`attachment-chip-${doc.id}`).hasAttribute("data-file-card-open")).toBe(true)
    expect(within(card(doc)).getByRole("button", { name: `Remove ${doc.filename}` }).className).toContain("bg-black/60")
  })

  it("draws at the card's measured width", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    showFiles([doc])
    vi.spyOn(card(doc), "getBoundingClientRect").mockReturnValue({ width: 347.5 } as DOMRect)
    sight(card(doc), true)
    await flush()
    expect(renderer.pdfThumbnail.mock.calls[0][1]).toBe(347.5)
  })

  it("keeps its title, size, Save and Remove over the page, in the light-on-picture tone", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    showFiles([doc])
    const before = within(card(doc)).getByTestId(`attachment-title-${doc.id}`).className
    expect(before).toContain("text-[var(--text-primary)]")
    sight(card(doc), true)
    await flush()
    expect(within(card(doc)).getByTestId(`attachment-title-${doc.id}`).className).toContain("text-white")
    expect(within(card(doc)).getByTestId(`attachment-title-${doc.id}`).textContent).toBe("plan.pdf")
    expect(within(card(doc)).getByTestId(`attachment-size-${doc.id}`).textContent).toBe("121 KB")
    expect(within(card(doc)).getByRole("button", { name: "Remove plan.pdf" }).className).toContain("text-white")
  })

  it("keeps its card, with the file-type face, title and Save, when the page cannot be drawn", async () => {
    renderer.pdfThumbnail.mockRejectedValueOnce(Object.assign(new Error("locked"), { name: "PasswordException" })).mockResolvedValue("blob:ok")
    showFiles([doc, other])
    sight(card(doc), true)
    await flush()
    expect(pageOf(doc)).toBeNull()
    const face = within(card(doc)).getByTestId(`attachment-chip-${doc.id}`)
    expect(face.querySelector("svg")).toBeNull()
    expect(card(doc).querySelectorAll("svg:not(button svg):not(a svg)").length).toBeGreaterThan(0)
    expect(screen.queryByTestId(`attachment-window-${doc.id}`)).toBeNull()
    expect(within(card(doc)).getByTestId(`attachment-title-${doc.id}`).textContent).toBe("plan.pdf")
    expect(within(card(doc)).getByRole("link", { name: "Download plan.pdf" })).toBeTruthy()
    // The other PDF is unaffected.
    sight(card(other), true)
    await flush()
    expect(pageOf(other)!.getAttribute("src")).toBe("blob:ok")
  })

  it("remembers a failure: showing the file again does not fetch it again", async () => {
    renderer.pdfThumbnail.mockRejectedValue(new Error("damaged"))
    const first = showFiles([doc])
    sight(card(doc), true)
    await flush()
    first.unmount()
    showFiles([doc])
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    expect(pageOf(doc)).toBeNull()
    expect(screen.getByTestId(`attachment-chip-${doc.id}`)).toBeTruthy()
  })

  it.each([
    ["unreadable", new PdfSourceError("unreadable")],
    ["password", Object.assign(new Error("locked"), { name: "PasswordException" })],
    ["too-large", new PdfSourceError("too-large")],
  ])("remembers a %s failure, which the file itself causes: showing it again draws nothing", async (_kind, error) => {
    renderer.pdfThumbnail.mockRejectedValue(error)
    const first = showFiles([doc])
    sight(card(doc), true)
    await flush()
    expect(thumbnailCacheSize()).toBe(1)
    first.unmount()
    showFiles([doc])
    // The entry is there at once: the card is not even watched.
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    expect(pageOf(doc)).toBeNull()
  })

  it("does not remember a network failure: the card keeps its face now and draws the page when it is shown again", async () => {
    renderer.pdfThumbnail.mockRejectedValueOnce(new PdfSourceError("network")).mockResolvedValue("blob:later")
    const first = showFiles([doc])
    sight(card(doc), true)
    await flush()
    expect(pageOf(doc)).toBeNull()
    expect(screen.getByTestId(`attachment-chip-${doc.id}`)).toBeTruthy()
    expect(thumbnailCacheSize()).toBe(0)
    first.unmount()
    showFiles([doc])
    sight(card(doc), true)
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(2)
    expect(pageOf(doc)!.getAttribute("src")).toBe("blob:later")
  })

  it("shows a drawn page again from the cache, without drawing it, and keeps it while the card is shown", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    const first = showFiles([doc])
    sight(card(doc), true)
    await flush()
    first.unmount()
    showFiles([doc])
    expect(pageOf(doc)!.getAttribute("src")).toBe("blob:page-1")
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    expect(thumbnailCacheSize()).toBe(1)
  })

  it("is stopped when the card leaves the screen before it starts, and tried again when it returns", async () => {
    renderer.pdfThumbnail.mockReturnValue(new Promise(() => {}))
    showFiles([doc])
    sight(card(doc), true)
    await flush()
    const signal = renderer.pdfThumbnail.mock.calls[0][2] as AbortSignal
    sight(card(doc), false)
    expect(signal.aborted).toBe(true)
    sight(card(doc), true)
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(2)
    expect((renderer.pdfThumbnail.mock.calls[1][2] as AbortSignal).aborted).toBe(false)
  })

  it("is stopped when the card unmounts, and a result that arrives after is not kept", async () => {
    let finish: (url: string) => void = () => {}
    renderer.pdfThumbnail.mockReturnValue(new Promise<string>((resolve) => { finish = resolve }))
    const view = showFiles([doc])
    sight(card(doc), true)
    await flush()
    const signal = renderer.pdfThumbnail.mock.calls[0][2] as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    finish("blob:late")
    await flush()
    expect(thumbnailCacheSize()).toBe(0)
  })

  it("does not draw where there is no IntersectionObserver, and keeps the file-type face", async () => {
    vi.stubGlobal("IntersectionObserver", undefined)
    showFiles([doc])
    await flush()
    expect(renderer.pdfThumbnail).not.toHaveBeenCalled()
    expect(pageOf(doc)).toBeNull()
    expect(screen.getByTestId(`attachment-chip-${doc.id}`)).toBeTruthy()
  })

  it("opens the viewer for that PDF alone, before and after the page is drawn: the pictures beside it keep their gallery", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    const opened: string[] = []
    const layout = vi.fn<OpenViewTab>((file) => { opened.push(file.url); return true })
    const twin = wire("wia_000000000004", "twin.png", "image/png")
    showFiles([shot, doc, twin], layout)
    fireEvent.click(screen.getByTestId(`attachment-tile-${shot.id}`))
    fireEvent.click(screen.getByTestId(`attachment-chip-${doc.id}`))
    sight(card(doc), true)
    await flush()
    fireEvent.click(screen.getByTestId(`attachment-chip-${doc.id}`))
    expect(opened).toEqual([urlOf(shot), urlOf(doc), urlOf(doc)])
    expect(galleryOf({ url: urlOf(shot), name: "shot.png" }).map((file) => file.url)).toEqual([urlOf(shot), urlOf(twin)])
    expect(galleryOf({ url: urlOf(doc), name: "plan.pdf" }).map((file) => file.url)).toEqual([urlOf(doc)])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("is a link to the file where there is no viewer to open it in, and opens no modal", () => {
    showFiles([doc])
    const link = screen.getByTestId(`attachment-chip-${doc.id}`)
    expect(link.tagName).toBe("A")
    expect(link.getAttribute("href")).toBe(urlOf(doc))
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
