import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { AttachmentsSection, currentFileCount } from "../task-page/attachments"

/* The Files tab lists every file of the Todo: those on the Todo itself and those its comments carry. A comment file
 * says so and leads to its comment; the gateway's removal rule is the same for both, so the remove control follows
 * the capability and nothing else. */

const caps = { attach: true, operatorControls: true }
vi.mock("@/hooks/use-todo-capabilities", () => ({ useTodoCapabilities: () => caps }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: { ...actual.api, workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}` },
  }
})

function row(id: string, extra: Partial<WorkItemAttachmentWire> = {}): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-1", commentId: null, filename: "notes.md", mime: "text/markdown", bytes: 2048, sha256: "0".repeat(64),
    storagePath: "/x", uploadedBy: "operator", createdAt: "2026-01-01T00:00:00.000Z", supersededBy: null, ...extra,
  }
}

const COMMENT = "wic_0a1b2c3d4e5f"
const shot = row("wia_000000000001", { commentId: COMMENT, filename: "shot.png", mime: "image/png" })
const notes = row("wia_000000000002", { commentId: COMMENT, filename: "notes.md" })
const own = row("wia_000000000003", { filename: "brief.pdf", mime: "application/pdf" })

function show(attachments: WorkItemAttachmentWire[], onOpenComment?: (id: string) => void, onRemove = vi.fn()) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  render(
    <MemoryRouter>
      <AttachmentsSection attachments={attachments} onUpload={vi.fn()} onRemove={onRemove} onOpenComment={onOpenComment} />
    </MemoryRouter>,
  )
  return onRemove
}

afterEach(() => {
  caps.operatorControls = true
  vi.unstubAllGlobals()
})

describe("the Files tab with comment files", () => {
  it("lists files that are all on comments: each on its own row, the image also previewed in the strip", () => {
    show([shot, notes])
    expect(screen.queryByTestId("attachment-strip")).toBeNull()
    const group = screen.getByTestId("attachment-comment-files")
    expect(within(group).getByTestId("attachment-chip-wia_000000000001")).toBeTruthy()
    expect(within(group).getByTestId("attachment-chip-wia_000000000002").getAttribute("href")).toBe("/api/work-items/TSK-1/attachments/wia_000000000002")
    expect(within(screen.getByTestId("attachment-previews")).getByTestId("attachment-tile-wia_000000000001")).toBeTruthy()
  })

  it("tells the Todo's own files from comment files, and each comment file leads to its comment", () => {
    const onOpenComment = vi.fn()
    show([own, shot, notes], onOpenComment)
    expect(within(screen.getByTestId("attachment-strip")).getByTestId("attachment-chip-wia_000000000003")).toBeTruthy()
    expect(within(screen.getByTestId("attachment-strip")).queryByTestId("attachment-tile-wia_000000000001")).toBeNull()
    expect(within(screen.getByTestId("attachment-comment-files")).getByText("From comments")).toBeTruthy()
    expect(screen.queryByTestId("attachment-comment-link-wia_000000000003")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Go to the comment that carries shot.png" }))
    expect(onOpenComment).toHaveBeenCalledWith(COMMENT)
  })

  it("names a comment file as such even where the page offers no way to reach the comment", () => {
    show([notes])
    expect(within(screen.getByTestId("attachment-row-wia_000000000002")).getByText("From a comment")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Go to the comment/ })).toBeNull()
  })

  it("counts only current files, comment or Todo level, and keeps superseded versions under Earlier versions", () => {
    const older = row("wia_000000000004", { commentId: COMMENT, supersededBy: notes.id })
    const all = [own, shot, notes, older]
    expect(currentFileCount(all)).toBe(3)
    const onOpenComment = vi.fn()
    show(all, onOpenComment)
    const details = screen.getByTestId("attachment-earlier-versions")
    expect(within(details).getByText("Earlier versions (1)")).toBeTruthy()
    expect(screen.queryByTestId("attachment-chip-wia_000000000004")).toBeNull()
    fireEvent.click(within(screen.getByTestId("attachment-earlier-wia_000000000004")).getByRole("button", { name: /Go to the comment/ }))
    expect(onOpenComment).toHaveBeenCalledWith(COMMENT)
  })

  it("removes a comment file as it removes a Todo's own file", async () => {
    await preloadDialogPopup()
    const onRemove = show([own, notes])
    fireEvent.click(screen.getByTestId("attachment-remove-wia_000000000002"))
    fireEvent.click(await screen.findByTestId("attachment-remove-confirm"))
    expect(onRemove).toHaveBeenCalledWith(notes)
  })

  it("offers no remove control where the viewer cannot remove files", () => {
    caps.operatorControls = false
    show([own, shot, notes])
    expect(screen.queryByTestId("attachment-remove-wia_000000000001")).toBeNull()
    expect(screen.queryByTestId("attachment-remove-wia_000000000002")).toBeNull()
    expect(screen.queryByTestId("attachment-remove-wia_000000000003")).toBeNull()
  })
})
