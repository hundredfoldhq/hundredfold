import { describe, expect, it } from "vitest"
import { tabForLocation, tabPath } from "@/components/shell/tabs/registry"
import { openRouteTab } from "@/routes/chat/layout/route-tab"
import {
  closeVanishedChat,
  createPreviewLayout,
  createSplitLayout,
  emptySplitLayout,
  groupsOf,
  keepTab,
  openInFocusedGroup,
  openNoteTab,
  placeTab,
  splitGroup,
  type SplitLayout,
} from "@/routes/chat/layout/split-layout"
import { applySplitDrop } from "@/routes/chat/layout/split-drop"
import { pinTab } from "@/routes/chat/layout/pinned-tabs"
import { restoreSplitLayout, serializeSplitLayout } from "@/routes/chat/layout/split-layout-storage"
import { isDocTabId, opensFromOutside, parseDocTabId } from "@/routes/chat/layout/tab-kind"
import { noteAt, noteHref, noteTabId, parseNoteTabId } from "../note-address"

const A = "note:knowledge/product/a.md"
const B = "note:knowledge/product/b.md"
const PERSON = "note:people/n_1"

const tabs = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const only = (layout: SplitLayout) => groupsOf(layout)[0]!

describe("a note's address", () => {
  it.each([
    "/notes/n/product/a",
    "/notes/all/n/product/a",
    "/notes/f/product/n/product/a",
  ])("opens the same tab for the old link %s", (path) => {
    expect(tabForLocation({ pathname: path, search: "" })?.tabId).toBe(A)
    expect(tabPath(A, undefined)).toBe("/notes/all/n/product/a")
  })

  it("reads a person's note before the knowledge folder's rule", () => {
    expect(tabForLocation({ pathname: "/notes/people/n_1", search: "" })?.tabId).toBe(PERSON)
    expect(tabPath(PERSON, undefined)).toBe("/notes/people/n_1")
  })

  it.each(["/notes", "/notes/all", "/notes/f/product"])("leaves the list at %s to the Notes tab", (path) => {
    expect(tabForLocation({ pathname: path, search: "" })?.tabId).toBe("app:notes")
  })

  it("reads a Notes tab stored while showing a note as the list", () => {
    expect(tabPath("app:notes", { path: "all/n/product/a" })).toBe("/notes")
  })

  it("round-trips names with spaces and reserved characters", () => {
    const ref = { kind: "agent", path: "knowledge/a b/c#d?.md" } as const
    expect(noteAt(noteHref(ref))).toEqual(ref)
    expect(parseNoteTabId(noteTabId(ref))).toEqual(ref)
  })

  it.each(["note:", "note:people/", "note:people/a/b", "note:somewhere/else.md", "note:knowledge/a.txt"])("names no note: %s", (id) => {
    expect(parseNoteTabId(id)).toBeNull()
  })

  it("is a document tab a drag can open", () => {
    expect(isDocTabId(A)).toBe(true)
    expect(opensFromOutside(A)).toBe(true)
    expect(parseDocTabId(PERSON)).toEqual({ kind: "note", tabId: PERSON, note: { kind: "human", id: "n_1" } })
  })
})

describe("a note's preview", () => {
  it("takes the place of the note previewed before it, never of a chat", () => {
    let layout = openNoteTab(createPreviewLayout("chat-1"), A)
    expect(only(layout)).toMatchObject({ tabs: ["chat-1", A], activeTab: A, previewTab: "chat-1", previewNote: A })

    layout = openNoteTab(layout, B)
    expect(only(layout)).toMatchObject({ tabs: ["chat-1", B], activeTab: B, previewTab: "chat-1", previewNote: B })
  })

  it("is left alone by the next chat, which takes the previewed chat's place", () => {
    const layout = openInFocusedGroup(openNoteTab(createPreviewLayout("chat-1"), A), "chat-2")
    expect(only(layout)).toMatchObject({ tabs: ["chat-2", A], activeTab: "chat-2", previewTab: "chat-2", previewNote: A })
  })

  it("shows a note that is open where it is: one tab for each note", () => {
    const split = splitGroup(openNoteTab(createSplitLayout(["chat-1"]), A), only(createSplitLayout(["chat-1"])).id, "right", B)
    const layout = openNoteTab(split, A)
    expect(tabs(layout)).toEqual([["chat-1", A], [B]])
    expect(layout.focusedGroupId).toBe(groupsOf(layout)[0]!.id)
  })

  it("is kept by keeping it, and the next note then opens beside it", () => {
    const layout = openNoteTab(keepTab(openNoteTab(createSplitLayout(["chat-1"]), A), A), B)
    expect(only(layout)).toMatchObject({ tabs: ["chat-1", A, B], previewNote: B })
  })

  it("is kept by being dragged to a strip, or pinned", () => {
    const opened = openNoteTab(createSplitLayout(["chat-1"]), A)
    expect(only(placeTab(opened, only(opened).id, A, 0)).previewNote).toBeUndefined()
    expect(only(pinTab(opened, A)).previewNote).toBeUndefined()
  })

  it("gets a pane of its own on an empty workspace", () => {
    expect(only(openNoteTab(emptySplitLayout(), A))).toMatchObject({ tabs: [A], previewNote: A })
  })

  it("is what an address opens", () => {
    const layout = openRouteTab(createSplitLayout(["chat-1"]), { tabId: A })
    expect(only(layout).previewNote).toBe(A)
    // Arriving at an address whose tab is open and kept leaves it kept.
    expect(only(openRouteTab(keepTab(layout, A), { tabId: A })).previewNote).toBeUndefined()
  })

  it("stays when the chat beside it is deleted", () => {
    expect(tabs(closeVanishedChat(openNoteTab(createSplitLayout(["chat-1"]), A), "chat-1"))).toEqual([[A]])
  })

  it("opens beside a pane's chat when dragged to its edge", () => {
    const base = createSplitLayout(["chat-1"])
    const layout = applySplitDrop(base, A, { region: "right", key: "chat-1", groupId: only(base).id }, { columns: 1, cap: 4 })
    expect(tabs(layout)).toEqual([["chat-1"], [A]])
    expect(groupsOf(layout)[1]!.previewNote).toBeUndefined()
  })

  it("comes back from storage, and only as a note's", () => {
    const stored = serializeSplitLayout(openNoteTab(createPreviewLayout("chat-1"), A))
    expect(only(restoreSplitLayout(stored))).toMatchObject({ previewTab: "chat-1", previewNote: A })

    const forged = JSON.parse(stored) as { root: { previewNote: string } }
    forged.root.previewNote = "chat-1"
    expect(only(restoreSplitLayout(JSON.stringify(forged))).previewNote).toBeUndefined()
  })
})
