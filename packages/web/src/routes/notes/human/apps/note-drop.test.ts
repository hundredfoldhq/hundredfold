import { afterEach, describe, expect, it } from "vitest"
import { customAppDragId } from "@/apps/app-tabs"
import { clearPaneTabDrag, PANE_TAB_DND_MIME, writePaneTabDrag } from "@/routes/chat/layout/pane-tab-dnd"
import { appForNote, TAKES_APPS } from "./note-drop"

const held = { types: [PANE_TAB_DND_MIME], setData() {} } as unknown as DataTransfer

function at(x: number, y: number, tabId: string, takes = true) {
  document.body.innerHTML = `<div ${takes ? TAKES_APPS : ""}><p></p></div>`
  const note = document.body.firstElementChild!
  note.getBoundingClientRect = () => ({ left: 100, right: 900, top: 50, bottom: 750 }) as DOMRect
  writePaneTabDrag(held, { groupId: "", tabId })
  return appForNote({ dataTransfer: held, target: note.firstElementChild!, clientX: x, clientY: y })
}

afterEach(clearPaneTabDrag)

describe("an app held over a note", () => {
  const SEED = customAppDragId("seed-box")

  it("is the note's in its middle and up to its top, and not within 48 pixels of its sides and foot", () => {
    expect([at(500, 400, SEED), at(148, 51, SEED), at(851, 701, SEED)]).toEqual(["seed-box", "seed-box", "seed-box"])
    expect([at(147, 400, SEED), at(852, 400, SEED), at(500, 702, SEED)]).toEqual([null, null, null])
  })

  it("is not the note's where the note takes none, and no other tab is", () => {
    expect(at(500, 400, SEED, false)).toBeNull()
    expect([at(500, 400, "apps:seed-box"), at(500, 400, "app:calendar"), at(500, 400, "a-chat")]).toEqual([null, null, null])
  })
})
