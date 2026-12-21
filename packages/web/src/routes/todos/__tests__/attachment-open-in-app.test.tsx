import "@/test/preload-dialogs"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import type { ReactNode } from "react"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { AttachmentsSection } from "../task-page/attachments"
import { AttachmentChips } from "../task-page/comment-attachments"
import { ViewTabOpenContext, type OpenViewTab } from "@/components/chat/file-open-context"
import { installGatewayTransport, type GatewayTransport } from "@/lib/gateway-transport"
import { clearGalleries, galleryOf } from "@/lib/gateway-gallery"

/* Tapping a Todo's attachment opens it inside the app, never a browser tab and never a modal: in the viewer, as a tab
 * beside the chat on desktop in the layout, else the viewer route. An image too. */

vi.mock("@/hooks/use-todo-capabilities", () => ({ useTodoCapabilities: () => ({ attach: true, operatorControls: true }) }))

function attachment(id: string, over: Partial<WorkItemAttachmentWire>): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-1", commentId: null, filename: "notes.md", mime: "text/markdown", bytes: 2048, sha256: "0".repeat(64),
    storagePath: "/x", uploadedBy: "operator", createdAt: "2026-01-01T00:00:00.000Z", supersededBy: null, ...over,
  }
}

const pdf = attachment("wia_000000000001", { filename: "spec.pdf", mime: "application/pdf" })
const shot = attachment("wia_000000000002", { filename: "mock-up.png", mime: "image/png" })

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function setup(ui: ReactNode, layout: OpenViewTab | null = null) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  return render(
    <MemoryRouter initialEntries={["/todos/TSK-1"]}>
      <ViewTabOpenContext.Provider value={layout}>{ui}</ViewTabOpenContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}

afterEach(() => {
  clearGalleries()
  vi.unstubAllGlobals()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
  vi.restoreAllMocks()
})

const shots = ["wia_00000000000a", "wia_00000000000b", "wia_00000000000c"].map((id, index) => attachment(id, { filename: `shot-${index + 1}.png`, mime: "image/png" }))
const clip = attachment("wia_00000000000d", { filename: "demo.mp4", mime: "video/mp4" })
const urlOf = (id: string) => `/api/work-items/TSK-1/attachments/${id}`

describe("a Todo's images step through each other in the viewer", () => {
  it("files a comment's screenshots, in order, when the second is opened, so left and right reach the first and third", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<AttachmentChips attachments={shots} workItemId="TSK-1" />, layout)
    fireEvent.click(screen.getByTestId("comment-attachment-wia_00000000000b"))
    expect(layout).toHaveBeenCalledWith({ url: urlOf("wia_00000000000b"), name: "shot-2.png" }, null)
    expect(galleryOf({ url: urlOf("wia_00000000000b"), name: "shot-2.png" }).map((file) => file.name)).toEqual(["shot-1.png", "shot-2.png", "shot-3.png"])
  })

  it("files the Todo's attachment list the same way", () => {
    setup(<AttachmentsSection attachments={shots} onUpload={vi.fn()} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByTestId("attachment-tile-wia_00000000000c"))
    expect(galleryOf({ url: urlOf("wia_00000000000c"), name: "shot-3.png" })).toHaveLength(3)
  })

  it("files nothing for a comment with one screenshot, so the viewer shows no buttons", () => {
    setup(<AttachmentChips attachments={[shots[0]]} workItemId="TSK-1" />, vi.fn<OpenViewTab>(() => true))
    fireEvent.click(screen.getByTestId("comment-attachment-wia_00000000000a"))
    expect(galleryOf({ url: urlOf("wia_00000000000a"), name: "shot-1.png" })).toHaveLength(1)
  })

  it("runs the slideshow in the order the strips draw: the Todo's own files before the comments', whatever order the API lists them", () => {
    const own = attachment("wia_00000000000e", { filename: "own.png", mime: "image/png", commentId: null })
    const fromComment = attachment("wia_00000000000f", { filename: "from-comment.png", mime: "image/png", commentId: "wic_000000000001" })
    setup(<AttachmentsSection attachments={[fromComment, own]} onUpload={vi.fn()} onRemove={vi.fn()} />, vi.fn<OpenViewTab>(() => true))
    fireEvent.click(screen.getByTestId("attachment-tile-wia_00000000000e"))
    expect(galleryOf({ url: urlOf("wia_00000000000e"), name: "own.png" }).map((file) => file.name)).toEqual(["own.png", "from-comment.png"])
  })

  it("keeps a video and a file out of the slideshow", () => {
    setup(<AttachmentChips attachments={[shots[0], clip, pdf, shots[1]]} workItemId="TSK-1" />, vi.fn<OpenViewTab>(() => true))
    fireEvent.click(screen.getByTestId("comment-attachment-wia_00000000000b"))
    expect(galleryOf({ url: urlOf("wia_00000000000b"), name: "shot-2.png" }).map((file) => file.name)).toEqual(["shot-1.png", "shot-2.png"])
  })
})

describe("a Todo's attachments", () => {
  it("open a file chip in the viewer on a plain tap, and no longer carry a download attribute that would leave the app", () => {
    setup(<AttachmentsSection attachments={[pdf]} onUpload={vi.fn()} onRemove={vi.fn()} />)
    const chip = screen.getByTestId("attachment-chip-wia_000000000001")
    expect(chip.getAttribute("download")).toBeNull()
    expect(chip.getAttribute("href")).toBe("/api/work-items/TSK-1/attachments/wia_000000000001")
    expect(fireEvent.click(chip)).toBe(false)
    expect(screen.getByTestId("where").textContent).toBe("/view?src=%2Fapi%2Fwork-items%2FTSK-1%2Fattachments%2Fwia_000000000001&name=spec.pdf")
  })

  it("open as a tab beside the chat where the layout provides one", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<AttachmentsSection attachments={[pdf]} onUpload={vi.fn()} onRemove={vi.fn()} />, layout)
    fireEvent.click(screen.getByTestId("attachment-chip-wia_000000000001"))
    expect(layout).toHaveBeenCalledWith({ url: "/api/work-items/TSK-1/attachments/wia_000000000001", name: "spec.pdf" }, null)
    expect(screen.getByTestId("where").textContent).toBe("/todos/TSK-1")
  })

  it("leave a modified click on the chip to the browser", () => {
    setup(<AttachmentsSection attachments={[pdf]} onUpload={vi.fn()} onRemove={vi.fn()} />)
    expect(fireEvent.click(screen.getByTestId("attachment-chip-wia_000000000001"), { metaKey: true })).toBe(true)
    expect(screen.getByTestId("where").textContent).toBe("/todos/TSK-1")
  })

  it("open an earlier version in the viewer too", () => {
    const older = attachment("wia_000000000003", { filename: "spec.pdf", mime: "application/pdf", supersededBy: pdf.id })
    setup(<AttachmentsSection attachments={[older, pdf]} onUpload={vi.fn()} onRemove={vi.fn()} />)
    const link = screen.getByRole("link", { name: "Open earlier version of spec.pdf" })
    expect(link.getAttribute("download")).toBeNull()
    expect(fireEvent.click(link)).toBe(false)
    expect(screen.getByTestId("where").textContent).toContain("wia_000000000003")
  })

  it("open an image in the viewer too, not a lightbox", () => {
    setup(<AttachmentsSection attachments={[shot]} onUpload={vi.fn()} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000002"))
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/view?src=%2Fapi%2Fwork-items%2FTSK-1%2Fattachments%2Fwia_000000000002&name=mock-up.png")
  })

  it("open an image as a tab beside the chat where the layout provides one", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<AttachmentsSection attachments={[shot]} onUpload={vi.fn()} onRemove={vi.fn()} />, layout)
    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000002"))
    expect(layout).toHaveBeenCalledWith({ url: "/api/work-items/TSK-1/attachments/wia_000000000002", name: "mock-up.png" }, null)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/todos/TSK-1")
  })

  it("open a comment's file in the viewer too", () => {
    const notes = attachment("wia_00000000000e", { filename: "notes.md", mime: "text/markdown" })
    setup(<AttachmentChips attachments={[notes]} workItemId="TSK-1" />)
    const chip = screen.getByTestId("comment-attachment-wia_00000000000e")
    expect(chip.getAttribute("download")).toBeNull()
    expect(fireEvent.click(chip)).toBe(false)
    expect(screen.getByTestId("where").textContent).toContain("/view?src=")
  })

  it("open a comment's PDF, shown as a tile, in the viewer on its own", () => {
    setup(<AttachmentChips attachments={[pdf, shot]} workItemId="TSK-1" />)
    fireEvent.click(screen.getByTestId("comment-attachment-wia_000000000001"))
    expect(screen.getByTestId("where").textContent).toBe("/view?src=%2Fapi%2Fwork-items%2FTSK-1%2Fattachments%2Fwia_000000000001&name=spec.pdf")
    expect(galleryOf({ url: urlOf("wia_000000000001"), name: "spec.pdf" })).toHaveLength(1)
  })

  it("show their thumbnails through the native transport, where the page cannot reach the gateway origin itself", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const requests: string[] = []
    const transport: GatewayTransport = {
      profile: { id: "native:https://gw.example", origin: "https://gw.example" },
      httpUrl: (path) => `https://gw.example${path}`,
      socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: vi.fn(),
      request: async (path) => { requests.push(path); return new Response(new Blob(["png"], { type: "image/png" }), { status: 200 }) },
      navigate: vi.fn(),
    }
    const restore = installGatewayTransport(transport)
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shell/thumb")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    try {
      setup(<AttachmentsSection attachments={[shot]} onUpload={vi.fn()} onRemove={vi.fn()} />)
      const tile = screen.getByTestId("attachment-tile-wia_000000000002")
      await waitFor(() => expect(tile.querySelector("img")?.getAttribute("src")).toBe("blob:shell/thumb"))
      expect(requests).toEqual(["/api/work-items/TSK-1/attachments/wia_000000000002?thumb=1"])
    } finally {
      restore()
    }
  })

  it("drop a thumbnail the native transport cannot fetch, as a failed image does, instead of a broken glyph", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const restore = installGatewayTransport({
      profile: { id: "native:https://gw.example", origin: "https://gw.example" },
      httpUrl: (path) => `https://gw.example${path}`,
      socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: vi.fn(),
      request: async () => new Response("no", { status: 404 }),
      navigate: vi.fn(),
    })
    try {
      const missing = attachment("wia_000000000009", { filename: "gone.png", mime: "image/png" })
      setup(<AttachmentsSection attachments={[missing]} onUpload={vi.fn()} onRemove={vi.fn()} />)
      await waitFor(() => expect(screen.queryByTestId("attachment-tile-wia_000000000009")).toBeNull())
      expect(screen.getByTestId("attachment-chip-wia_000000000009")).toBeTruthy()
    } finally {
      restore()
    }
  })
})
