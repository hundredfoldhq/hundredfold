import { noticeTitles } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire } from "@/lib/api"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { AttachmentsSection } from "../task-page/attachments"

/* The Files tab lists one full-width card per file: the file's own preview with its whole name over the top, Save and
 * Remove laid over the corner and always drawn (a hover-only control does not exist on a phone), and Remove behind a
 * confirmation. jsdom does no layout, so the drawn ratio and the wrapping of a long name are checked in the browser
 * capture (e2e/ui-capture); what is held here is the structure and the classes that produce it. */

const caps = { attach: true, operatorControls: true }
vi.mock("@/hooks/use-todo-capabilities", () => ({ useTodoCapabilities: () => caps }))
const save = vi.hoisted(() => vi.fn())
vi.mock("@/lib/save-gateway-file", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/save-gateway-file")>()),
  canSaveFiles: () => true,
  saveGatewayFileReport: save,
}))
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
  "Quarterly-planning-proposal-final-v3-with-review-comments.pdf",
  "Quarterly-planning-proposal-final-v3-with-review-comments-second-pass.pdf",
  "Quarterly-planning-proposal-final-v3-with-review-comments-signed-copy.pdf",
]
const longFiles = LONG.map((filename, index) => row(`wia_00000000000${index + 1}`, { filename, mime: "application/pdf" }))
const shots = ["a", "b", "c"].map((name, index) => row(`wia_00000000001${index}`, { filename: `${name}.png`, mime: "image/png" }))

function show(attachments: WorkItemAttachmentWire[], onRemove = vi.fn(), installed = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: installed && query.includes("standalone"), addEventListener() {}, removeEventListener() {} }))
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

describe("the Files tab cards", () => {
  it("gives every file its own list card carrying the complete filename over it, however long and alike the names are", () => {
    show(longFiles)
    const cards = within(screen.getByTestId("attachment-strip")).getAllByRole("listitem")
    expect(cards).toHaveLength(LONG.length)
    LONG.forEach((name, index) => {
      expect(within(cards[index]).getByTestId(`attachment-title-wia_00000000000${index + 1}`).textContent).toBe(name)
    })
  })

  it("never cuts a name, by width or by lines, over a picture or a type: a phone has no tooltip to finish it", () => {
    show([row("wia_000000000030", { filename: `${"a-very-long-name-".repeat(14)}.png`, mime: "image/png" }), longFiles[0]])
    for (const id of ["wia_000000000030", "wia_000000000001"]) {
      const title = screen.getByTestId(`attachment-title-${id}`)
      expect(title.className).toContain("[overflow-wrap:anywhere]")
      // The title and the band it sits on take the height of the text; the card grows for it (`clip`, not `hidden`, which would drop that minimum).
      for (const box of [title, title.parentElement!]) {
        expect(box.className).not.toMatch(/line-clamp|truncate|ellipsis|whitespace-nowrap|overflow-hidden|\bmax-[wh]-|\babsolute\b/)
      }
      const card = screen.getByTestId(`attachment-row-${id}`)
      expect(card.className).toContain("overflow-clip")
      expect(card.className).not.toContain("overflow-hidden")
    }
  })

  it("fades the bands out in a strip of their own between the texts, never as a layer over them", () => {
    show([shots[0]])
    const card = screen.getByTestId("attachment-row-wia_000000000010")
    const strip = within(card).getByTestId("attachment-window-wia_000000000010")
    expect(strip.previousElementSibling).toBe(within(card).getByTestId("attachment-title-wia_000000000010").parentElement)
    expect(strip.nextElementSibling).toBe(within(card).getByTestId("attachment-size-wia_000000000010").parentElement)
    expect(strip.className).toMatch(/\bmin-h-16\b/)
    expect(card.innerHTML).not.toMatch(/(before|after):bg-gradient/)
  })

  it("marks the face of every card as the stop whose focus rings the card", () => {
    show([shots[0], longFiles[0]])
    expect(screen.getByTestId("attachment-tile-wia_000000000010").hasAttribute("data-file-card-open")).toBe(true)
    expect(screen.getByTestId("attachment-chip-wia_000000000001").hasAttribute("data-file-card-open")).toBe(true)
    for (const id of ["wia_000000000010", "wia_000000000001"]) {
      expect(screen.getByTestId(`attachment-row-${id}`).className).toContain("has-[[data-file-card-open]:focus-visible]:outline-2")
    }
  })

  it("is the picture itself for an image and the file's type for anything else, both opening the file", () => {
    show([...shots, longFiles[0]])
    expect(screen.getAllByRole("button", { name: /^Preview / })).toHaveLength(shots.length)
    expect(screen.queryByTestId("attachment-chip-wia_000000000010")).toBeNull()
    const link = screen.getByTestId("attachment-chip-wia_000000000001")
    expect(link.getAttribute("href")).toBe("/api/work-items/TSK-1/attachments/wia_000000000001")
    expect(screen.getByTestId("attachment-row-wia_000000000001").querySelector("svg.self-center")).toBeTruthy()
    expect(screen.getByTestId("attachment-row-wia_000000000010").querySelector("svg.self-center")).toBeNull()
  })

  it("keeps the size and the comment grouping on the card", () => {
    const onComment = row("wia_000000000020", { commentId: "wic_0a1b2c3d4e5f", filename: "from-comment.txt", bytes: 3 * 1024 * 1024 })
    show([longFiles[0], onComment])
    expect(screen.getByTestId("attachment-size-wia_000000000001").textContent).toBe("2 KB")
    expect(screen.getByTestId("attachment-size-wia_000000000020").textContent).toBe("3.0 MB")
    expect(within(screen.getByTestId("attachment-comment-files")).getByText("From a comment")).toBeTruthy()
  })

  it("sets the title in white over a picture, and in the theme's ink over a file with no picture", () => {
    show([shots[0], longFiles[0]])
    expect(screen.getByTestId("attachment-title-wia_000000000010").className).toContain("text-white")
    expect(screen.getByTestId("attachment-title-wia_000000000001").className).not.toContain("text-white")
  })

  it("offers Save on every card, named for its file", () => {
    show([shots[0], longFiles[0]])
    expect(screen.getByRole("link", { name: "Download a.png" }).getAttribute("download")).toBe("a.png")
    expect(screen.getByRole("link", { name: `Download ${LONG[0]}` }).getAttribute("download")).toBe(LONG[0])
  })

  it.each([["failed", "Couldn't save this file"], ["retry", "Tap again to save"], ["unavailable", "Saving isn't available here"]])(
    "says in a notice, in an installed app, when a save comes back %s", async (outcome, words) => {
      save.mockResolvedValue({ outcome })
      render(<Notices />)
      show([shots[0]], vi.fn(), true)
      fireEvent.click(screen.getByRole("button", { name: "Download a.png" }))
      await waitFor(() => expect(noticeTitles()).toEqual([words]))
    })
})

describe("removing a file", () => {
  it("shows the control on every card without hover, and only removes after the confirmation names the file", async () => {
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
