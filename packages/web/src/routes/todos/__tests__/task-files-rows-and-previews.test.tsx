import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { AttachmentsSection } from "../task-page/attachments"

/* The Files tab lists one file per full-width row with its whole name, previews the images in a strip that scrolls
 * rather than squeezes, and keeps Remove on screen (a hover-only control does not exist on a phone) behind a confirmation.
 * jsdom does no layout, so the measured box ratio and the scroll width are checked in the browser capture
 * (e2e/ui-capture); what is held here is the structure and the classes that produce it. */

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

const LONG = [
  "Refer-a-friend-proposal-final-v3-with-legal-review-comments.pdf",
  "Refer-a-friend-proposal-final-v3-with-legal-review-comments-2.pdf",
  "Refer-a-friend-proposal-final-v3-with-legal-review-comments-signed.pdf",
]
const longFiles = LONG.map((filename, index) => row(`wia_00000000000${index + 1}`, { filename, mime: "application/pdf" }))
const shots = ["a", "b", "c", "d", "e", "f"].map((name, index) => row(`wia_00000000001${index}`, { filename: `${name}.png`, mime: "image/png" }))

function show(attachments: WorkItemAttachmentWire[], onRemove = vi.fn()) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  render(
    <MemoryRouter>
      <AttachmentsSection attachments={attachments} onUpload={vi.fn()} onRemove={onRemove} />
    </MemoryRouter>,
  )
  return onRemove
}

afterEach(() => {
  caps.operatorControls = true
  vi.unstubAllGlobals()
})

describe("the Files tab rows", () => {
  it("gives every file its own list row carrying the complete filename, however long and alike the names are", () => {
    show(longFiles)
    const list = screen.getByTestId("attachment-strip")
    const rows = within(list).getAllByRole("listitem")
    expect(rows).toHaveLength(LONG.length)
    LONG.forEach((name, index) => {
      expect(within(rows[index]).getByTestId(`attachment-chip-wia_00000000000${index + 1}`).textContent).toBe(name)
    })
    // A name wraps; it is never cut to a fixed width.
    const name = screen.getByTestId("attachment-chip-wia_000000000001")
    expect(name.className).not.toMatch(/truncate|max-w-\[/)
    expect(name.className).toContain("[overflow-wrap:anywhere]")
  })

  it("keeps the type icon, the size and the comment grouping on the row", () => {
    const onComment = row("wia_000000000020", { commentId: "wic_0a1b2c3d4e5f", filename: "from-comment.txt", bytes: 3 * 1024 * 1024 })
    show([longFiles[0], onComment])
    expect(screen.getByTestId("attachment-size-wia_000000000001").textContent).toBe("2 KB")
    expect(screen.getByTestId("attachment-size-wia_000000000020").textContent).toBe("3.0 MB")
    expect(screen.getByTestId("attachment-row-wia_000000000001").querySelector("svg")).toBeTruthy()
    expect(within(screen.getByTestId("attachment-comment-files")).getByText("From a comment")).toBeTruthy()
  })
})

describe("the preview strip", () => {
  it("previews each image once, in a scrollable region whose tiles do not shrink; a PDF is a tile, other files get none", () => {
    show([...shots, longFiles[0], row("wia_000000000030", { filename: "data.csv", mime: "text/csv" })])
    const strip = screen.getByTestId("attachment-previews")
    expect(strip.getAttribute("role")).toBe("region")
    expect(strip.className).toContain("overflow-x-auto")
    expect(within(strip).getAllByRole("button", { name: /^Preview / })).toHaveLength(shots.length + 1)
    expect(within(strip).queryByTestId("attachment-tile-wia_000000000030")).toBeNull()
    for (const tile of within(strip).getAllByTestId(/^attachment-tile-/)) {
      expect(tile.parentElement!.className).toContain("flex-none")
    }
    for (const image of shots) {
      expect(within(strip).getByTestId(`attachment-tile-${image.id}`).querySelector("img")!.className).toContain("aspect-[1.618/1]")
    }
    // The PDF's tile holds the same box with the file-type icon in it until its first page is drawn.
    expect(within(strip).getByTestId("attachment-tile-wia_000000000001").firstElementChild!.className).toContain("aspect-[1.618/1]")
  })

  it("draws no strip when there is nothing to preview", () => {
    show([row("wia_000000000030", { filename: "data.csv", mime: "text/csv" }), row("wia_000000000031", { filename: "notes.md", mime: "text/markdown" })])
    expect(screen.queryByTestId("attachment-previews")).toBeNull()
  })
})

describe("removing a file", () => {
  it("shows the control on every row without hover, and only removes after the confirmation names the file", async () => {
    await preloadDialogPopup()
    const onRemove = show(longFiles)
    for (const file of longFiles) {
      expect(screen.getByTestId(`attachment-remove-${file.id}`).className).not.toMatch(/opacity-0/)
    }
    fireEvent.click(screen.getByTestId("attachment-remove-wia_000000000002"))
    expect((await screen.findByRole("dialog")).textContent).toContain(LONG[1])
    expect(onRemove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("attachment-remove-cancel"))
    expect(onRemove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("attachment-remove-wia_000000000002"))
    fireEvent.click(await screen.findByTestId("attachment-remove-confirm"))
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onRemove).toHaveBeenCalledWith(longFiles[1])
  })
})
