import "@/test/preload-dialogs"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import type { ReactNode } from "react"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { AttachmentTile, useAttachmentPreview } from "../task-page/attachment-preview"
import { ViewTabOpenContext, type OpenViewTab } from "@/components/chat/file-open-context"
import { viewTabId } from "@/routes/chat/layout/view-tab"

/* A Todo's attachment gallery opens what is tapped in the in-app viewer: a `view:` tab beside the chat where the layout
 * has one, else the viewer's full-screen route. Never a modal, for a picture or a video. */

vi.mock("@/lib/api", () => ({
  api: {
    workItemAttachmentUrl: (id: string, attachmentId: string) => `/api/work-items/${id}/attachments/${attachmentId}`,
  },
}))

function attachment(id: string, filename: string, mime: string): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-1", commentId: null, filename, mime, bytes: 2048, sha256: "0".repeat(64),
    storagePath: "/x", uploadedBy: "operator", createdAt: "2026-01-01T00:00:00.000Z",
  }
}

const first = attachment("wia_000000000001", "first.png", "image/png")
const second = attachment("wia_000000000002", "second.png", "image/png")
const clip = attachment("wia_000000000003", "clip.mp4", "video/mp4")
const gallery = [first, second, clip]

function Gallery() {
  const preview = useAttachmentPreview()
  return (
    <>
      {gallery.map((item) => <AttachmentTile key={item.id} attachment={item} preview={preview} gallery={gallery} />)}
      {preview.lightbox}
    </>
  )
}

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function setup(ui: ReactNode, layout: OpenViewTab | null) {
  return render(
    <MemoryRouter initialEntries={["/todos/TSK-1"]}>
      <ViewTabOpenContext.Provider value={layout}>{ui}</ViewTabOpenContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}

afterEach(() => vi.restoreAllMocks())

describe("the attachment gallery", () => {
  it("opens a tapped picture as a view: tab, with no dialog", () => {
    const opened: string[] = []
    const layout = vi.fn<OpenViewTab>((file) => { opened.push(viewTabId(file)); return true })
    setup(<Gallery />, layout)

    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000002"))

    expect(opened).toEqual([viewTabId({ url: "/api/work-items/TSK-1/attachments/wia_000000000002", name: "second.png" })])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/todos/TSK-1")
  })

  it("opens a tapped video as a view: tab too, not the video dialog", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<Gallery />, layout)

    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000003"))

    expect(layout).toHaveBeenCalledWith({ url: "/api/work-items/TSK-1/attachments/wia_000000000003", name: "clip.mp4" }, null)
    expect(screen.queryByTestId("attachment-video-dialog")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("pushes the viewer route where no layout takes it", () => {
    setup(<Gallery />, null)
    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000001"))
    expect(screen.getByTestId("where").textContent).toBe("/view?src=%2Fapi%2Fwork-items%2FTSK-1%2Fattachments%2Fwia_000000000001&name=first.png")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("opens each tap on its own: the gallery's previous/next is dropped, so another picture is another tap", () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<Gallery />, layout)
    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000001"))
    fireEvent.click(screen.getByTestId("attachment-tile-wia_000000000002"))
    expect(layout.mock.calls.map(([file]) => file.name)).toEqual(["first.png", "second.png"])
    expect(screen.queryByTestId("attachment-lightbox-next")).toBeNull()
  })
})
