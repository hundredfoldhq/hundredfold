import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { bareRuns, isBareLink, joinedSpaces, noteLinkAt } from "@/lib/note-link"
import { HUMAN_NOTES_KEY } from "../../people"
import type { HumanNote } from "../../types"
import { linkLook, pastedLink } from "../use-note-links"
import { NoteWords } from "../words"

const note = (more: Partial<HumanNote> = {}): HumanNote => ({
  id: "n1", title: "Packing list", folder: "", updatedAt: "2026-03-02T10:00:00.000Z", preview: "", hasCanvas: false, role: "owner", ...more,
})

describe("what a link is shown as", () => {
  it("is nothing private before the reader's list is in", () => {
    expect(linkLook(undefined, "n1")).toMatchObject({ words: "Note", muted: true })
  })

  it("is the note's title as the list has it", () => {
    expect(linkLook([note()], "n1")).toMatchObject({ words: "Packing list", label: "Link to note: Packing list", muted: false })
    expect(linkLook([note({ title: "" })], "n1").words).toBe("Untitled")
  })

  it("says no more than that it is private of a note the list does not hold", () => {
    expect(linkLook([note()], "n2")).toMatchObject({ words: "Private note", label: "Link to a private note", muted: true })
  })

  it("says that the reader's own note is deleted", () => {
    expect(linkLook([note({ deletedAt: "2026-03-03T10:00:00.000Z" })], "n1")).toMatchObject({ words: "Packing list · deleted", muted: true })
  })
})

describe("a link's address", () => {
  it("names a note, and one block of it", () => {
    expect(noteLinkAt("/notes/people/n1")).toEqual({ id: "n1" })
    expect(noteLinkAt("/notes/people/n1#b-2")).toEqual({ id: "n1", block: "b-2" })
    for (const other of ["/notes/people/n1?x=1", "/notes/all", "https://other.example/notes/people/n1", null]) expect(noteLinkAt(other)).toBeNull()
  })

  it("is drawn by its title only where the link has no words", () => {
    expect(isBareLink(" ", "/notes/people/n1")).toBe(true)
    expect(isBareLink("here", "/notes/people/n1")).toBe(false)
    expect(isBareLink(" ", "https://example.com")).toBe(false)
  })

  it("is made from a pasted address of this app, and from no other", () => {
    const here = window.location.origin
    expect(pastedLink(`${here}/notes/people/n1#b2`)).toEqual({ address: "/notes/people/n1#b2" })
    expect(pastedLink("/notes/people/n1")).toEqual({ address: "/notes/people/n1" })
    expect(pastedLink(`${here}/notes/all/n/plans/spring`)).toEqual({ address: "/notes/all/n/plans/spring", words: "spring" })
    // A dot is written so that the editor does not take the address for a website's.
    expect(pastedLink(`${here}/notes/all/n/plans/v1.2`)).toEqual({ address: "/notes/all/n/plans/v1%2E2", words: "v1.2" })
    for (const other of ["https://elsewhere.example/notes/people/n1", `see ${here}/notes/people/n1`, `${here}/notes/people/n1 and more`, `${here}/notes/all`, "words"]) {
      expect(pastedLink(other), other).toBeNull()
    }
  })
})

describe("a text's runs, which formatting splits", () => {
  const to = (link: string, insert: string, bold?: boolean) => ({ insert, attributes: { link, ...(bold ? { bold } : {}) } })
  const note = "/notes/people/n1"
  const worded = [to(note, "my", true), to(note, " "), to(note, "list", true)]

  it("hold no link of its own between two of a link's words", () => {
    expect(bareRuns(worded)).toEqual([false, false, false])
    expect(bareRuns([{ insert: "see " }, to(note, " ", true), to(note, " "), to("/notes/people/n2", " "), { insert: " on" }]))
      .toEqual([false, true, true, true, false])
  })

  it("are copied with that space among the words beside it", () => {
    expect(joinedSpaces(worded)).toEqual([to(note, "my ", true), to(note, "list", true)])
    expect(joinedSpaces([to(note, " "), to(note, "list", true)])).toEqual([to(note, " list", true)])
    const alone = [{ insert: "see " }, to(note, " ")]
    expect(joinedSpaces(alone)).toEqual(alone)
  })
})

describe("a link in the first drawing of a note", () => {
  const draw = (markdown: string, notes: HumanNote[], beside = vi.fn()) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    client.setQueryData(HUMAN_NOTES_KEY, notes)
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TabHostContext.Provider value={{ focusedTabId: null, setTabState: vi.fn(), beside }}>
            <NoteWords markdown={markdown} />
          </TabHostContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it("is read from the reader's list, and opens beside with the usual key", () => {
    const beside = vi.fn()
    const { container } = draw('See [](/notes/people/n1 "note") and [](/notes/people/n2 "note").', [note()], beside)
    const links = [...container.querySelectorAll<HTMLElement>("[data-note-link]")]
    expect(links.map((link) => link.textContent)).toEqual(["Packing list", "Private note"])
    fireEvent.click(links[0]!, { ctrlKey: true })
    expect(beside).toHaveBeenCalledWith("note:people/n1")
  })

  it("leaves a link with its own words as it is", () => {
    const { container } = draw("See [the list](/notes/people/n1).", [note()])
    expect(container.querySelector("[data-note-link]")).toBeNull()
    expect(container.querySelector("a")!.textContent).toBe("the list")
  })
})
