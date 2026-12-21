import "@/test/preload-dialogs"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { ViewTabOpenContext, type OpenViewTab } from "@/components/chat/file-open-context"
import { galleryOf } from "@/lib/gateway-gallery"
import { clearThumbnailCache, thumbnailCacheSize } from "@/lib/pdf/pdf-thumbnail-cache"
import { AttachmentsSection } from "../task-page/attachments"
import { AttachmentChips } from "../task-page/comment-attachments"

/* A PDF in the Files tab is previewed by its first page, drawn by the client: the tile shows the file-type icon in its
 * own box while the page loads, the page itself once drawn, and drops out of the strip (the row keeps its icon) when it
 * cannot be drawn. It starts only when the tile is on screen. The drawing itself is tested in lib/pdf. */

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

function strip(attachments: WorkItemAttachmentWire[], layout: OpenViewTab | null = null) {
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

describe("a PDF's preview tile", () => {
  it("is in the strip with the file-type icon in the tile's own box, and draws nothing until the tile is on screen", () => {
    strip([doc, shot])
    const tile = screen.getByTestId(`attachment-tile-${doc.id}`)
    expect(within(screen.getByTestId("attachment-previews")).getAllByRole("button", { name: /^Preview / })).toHaveLength(2)
    expect(tile.dataset.pdfThumbnail).toBe("pending")
    expect(tile.querySelector("img")).toBeNull()
    const loading = tile.firstElementChild!
    expect(loading.className).toContain("aspect-[1.618/1]")
    expect(loading.querySelector("svg")).toBeTruthy()
    expect(renderer.pdfThumbnail).not.toHaveBeenCalled()
    // The image does not ask the gateway for a thumbnail of its own.
    expect(watching.map((entry) => entry.options)).toEqual([{ rootMargin: "200px" }])
  })

  it("asks for page 1 by the attachment's address and size, with no range support assumed, when it comes on screen", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    strip([doc])
    const tile = screen.getByTestId(`attachment-tile-${doc.id}`)
    sight(tile, true)
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    const [source, width, signal] = renderer.pdfThumbnail.mock.calls[0]
    expect(source).toEqual({ url: urlOf(doc), size: 123_456, ranges: null })
    expect(width).toBe(208)
    expect(signal.aborted).toBe(false)
    const image = tile.querySelector("img")!
    expect(image.getAttribute("src")).toBe("blob:page-1")
    // The top of page 1, the way a document thumbnail reads, in the same box the icon had.
    expect(image.className).toContain("object-cover")
    expect(image.className).toContain("object-top")
    expect(image.className).toContain("aspect-[1.618/1]")
    expect(tile.dataset.pdfThumbnail).toBe("ready")
  })

  it("drops out of the strip, and keeps its row and the row's icon, when the page cannot be drawn", async () => {
    renderer.pdfThumbnail.mockRejectedValueOnce(Object.assign(new Error("locked"), { name: "PasswordException" })).mockResolvedValue("blob:ok")
    strip([doc, other])
    sight(screen.getByTestId(`attachment-tile-${doc.id}`), true)
    await flush()
    expect(screen.queryByTestId(`attachment-tile-${doc.id}`)).toBeNull()
    expect(screen.getByTestId(`attachment-tile-${other.id}`)).toBeTruthy()
    const row = screen.getByTestId(`attachment-row-${doc.id}`)
    expect(row.querySelector("svg")).toBeTruthy()
    expect(within(row).getByTestId(`attachment-chip-${doc.id}`).textContent).toBe("plan.pdf")
  })

  it("drops out of the strip, leaving no strip at all, when it was the only preview", async () => {
    renderer.pdfThumbnail.mockRejectedValue(new Error("damaged"))
    strip([doc])
    sight(screen.getByTestId(`attachment-tile-${doc.id}`), true)
    await flush()
    expect(screen.queryByTestId("attachment-previews")).toBeNull()
    expect(screen.getByTestId(`attachment-row-${doc.id}`)).toBeTruthy()
  })

  it("remembers a failure: showing the file again does not fetch it again", async () => {
    renderer.pdfThumbnail.mockRejectedValue(new Error("damaged"))
    const first = strip([doc])
    sight(screen.getByTestId(`attachment-tile-${doc.id}`), true)
    await flush()
    first.unmount()
    strip([doc])
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId(`attachment-tile-${doc.id}`)).toBeNull()
  })

  it("shows a drawn page again from the cache, without drawing it, and keeps it while the tile is shown", async () => {
    renderer.pdfThumbnail.mockResolvedValue("blob:page-1")
    const first = strip([doc])
    sight(screen.getByTestId(`attachment-tile-${doc.id}`), true)
    await flush()
    first.unmount()
    strip([doc])
    expect(screen.getByTestId(`attachment-tile-${doc.id}`).querySelector("img")!.getAttribute("src")).toBe("blob:page-1")
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(1)
    expect(thumbnailCacheSize()).toBe(1)
  })

  it("is stopped when the tile leaves the screen before it starts, and tried again when it returns", async () => {
    renderer.pdfThumbnail.mockReturnValue(new Promise(() => {}))
    strip([doc])
    const tile = screen.getByTestId(`attachment-tile-${doc.id}`)
    sight(tile, true)
    await flush()
    const signal = renderer.pdfThumbnail.mock.calls[0][2] as AbortSignal
    sight(tile, false)
    expect(signal.aborted).toBe(true)
    sight(tile, true)
    await flush()
    expect(renderer.pdfThumbnail).toHaveBeenCalledTimes(2)
    expect((renderer.pdfThumbnail.mock.calls[1][2] as AbortSignal).aborted).toBe(false)
  })

  it("is stopped when the tile unmounts, and a result that arrives after is not kept", async () => {
    let finish: (url: string) => void = () => {}
    renderer.pdfThumbnail.mockReturnValue(new Promise<string>((resolve) => { finish = resolve }))
    const view = strip([doc])
    sight(screen.getByTestId(`attachment-tile-${doc.id}`), true)
    await flush()
    const signal = renderer.pdfThumbnail.mock.calls[0][2] as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    finish("blob:late")
    await flush()
    expect(thumbnailCacheSize()).toBe(0)
  })

  it("does not draw where there is no IntersectionObserver, and keeps the icon", async () => {
    vi.stubGlobal("IntersectionObserver", undefined)
    strip([doc])
    await flush()
    expect(renderer.pdfThumbnail).not.toHaveBeenCalled()
    expect(screen.getByTestId(`attachment-tile-${doc.id}`).dataset.pdfThumbnail).toBe("pending")
  })

  it("opens the viewer for that PDF alone: the tap files no gallery, and the pictures beside it keep theirs", () => {
    const opened: string[] = []
    const layout = vi.fn<OpenViewTab>((file) => { opened.push(file.url); return true })
    const twin = wire("wia_000000000004", "twin.png", "image/png")
    strip([shot, doc, twin], layout)
    fireEvent.click(screen.getByTestId(`attachment-tile-${shot.id}`))
    fireEvent.click(screen.getByTestId(`attachment-tile-${doc.id}`))
    expect(opened).toEqual([urlOf(shot), urlOf(doc)])
    expect(galleryOf({ url: urlOf(shot), name: "shot.png" }).map((file) => file.url)).toEqual([urlOf(shot), urlOf(twin)])
    expect(galleryOf({ url: urlOf(doc), name: "plan.pdf" }).map((file) => file.url)).toEqual([urlOf(doc)])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("opens nothing in a modal where there is no viewer to open it in", () => {
    strip([doc])
    fireEvent.click(screen.getByTestId(`attachment-tile-${doc.id}`))
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("a PDF in a comment", () => {
  it("is a dense tile of the same kind, a fixed 70 px high, and drops to its file chip when it cannot be drawn", async () => {
    renderer.pdfThumbnail.mockRejectedValue(new Error("damaged"))
    const inComment = wire("wia_000000000009", "plan.pdf", "application/pdf", { commentId: "wic_0a1b2c3d4e5f" })
    render(<MemoryRouter><AttachmentChips attachments={[inComment]} workItemId="TSK-1" /></MemoryRouter>)
    const tile = screen.getByTestId(`comment-attachment-${inComment.id}`)
    expect(tile.tagName).toBe("BUTTON")
    expect(tile.firstElementChild!.className).toContain("h-[70px]")
    expect(tile.parentElement!.className).toContain("w-[118px]")
    sight(tile, true)
    await flush()
    expect(renderer.pdfThumbnail.mock.calls[0][1]).toBe(118)
    const chip = screen.getByTestId(`comment-attachment-${inComment.id}`)
    expect(chip.tagName).toBe("A")
    expect(chip.textContent).toContain("plan.pdf")
  })
})
