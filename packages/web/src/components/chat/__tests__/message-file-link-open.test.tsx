import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { formatMessage } from "../chat-messages"
import { inFileLinkSession } from "../file-link-session-context"
import { MemoryRouter, useLocation } from "react-router-dom"
import { FileOpenContext, type OpenFile } from "../file-open-context"

// Every path opens here: whether one does is file-link-reachability.test.tsx's to say.
vi.mock("@/lib/file-reachability", () => ({ useFileReachable: (path: string | null) => path !== null }))

function renderLink(openFile: OpenFile | null) {
  render(
    <FileOpenContext.Provider value={openFile}>
      {inFileLinkSession("chat-1", formatMessage("see `/workspace/report.md`"))}
    </FileOpenContext.Provider>,
  )
  return screen.getByRole("link", { name: "/workspace/report.md" })
}

// fireEvent.click returns false when the click's default (following the href
// into a new browser tab) was prevented.
describe("chat file links", () => {
  it("open inside the app on a plain click, with the session that linked them", () => {
    const openFile = vi.fn<OpenFile>(() => true)
    const link = renderLink(openFile)

    expect(fireEvent.click(link)).toBe(false)
    expect(openFile).toHaveBeenCalledWith("/workspace/report.md", "chat-1")
    // The href stays, for a modified click or a copied link.
    expect(link.getAttribute("href")).toBe("/file?path=%2Fworkspace%2Freport.md&session=chat-1")
    expect(link.getAttribute("target")).toBe("_blank")
  })

  it("leave modified and middle clicks to the browser", () => {
    const openFile = vi.fn<OpenFile>(() => true)
    const link = renderLink(openFile)

    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(fireEvent.click(link, modifier)).toBe(true)
    }
    expect(openFile).not.toHaveBeenCalled()
  })

  it("fall back to a new browser tab when the app cannot open them", () => {
    const declined = renderLink(vi.fn<OpenFile>(() => false))
    expect(fireEvent.click(declined)).toBe(true)
  })

  it("open in a new browser tab where nothing provides an opener", () => {
    const link = renderLink(null)
    expect(fireEvent.click(link)).toBe(true)
    expect(link.getAttribute("title")).toBe("Open /workspace/report.md in a new tab")
  })

  it("open the /file page in this window, a history entry, where nothing provides an opener but a router exists", () => {
    function Where() {
      return <span data-testid="where">{useLocation().pathname}{useLocation().search}</span>
    }
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    render(
      <MemoryRouter initialEntries={["/todos/TSK-1"]}>
        <FileOpenContext.Provider value={null}>
          {inFileLinkSession("chat-1", formatMessage("see `/workspace/report.md`"))}
        </FileOpenContext.Provider>
        <Where />
      </MemoryRouter>,
    )
    const link = screen.getByRole("link", { name: "/workspace/report.md" })
    expect(link.getAttribute("title")).toBe("Open /workspace/report.md")
    expect(fireEvent.click(link)).toBe(false)
    expect(screen.getByTestId("where").textContent).toBe("/file?path=%2Fworkspace%2Freport.md&session=chat-1")
    // A modified click is still the browser's.
    expect(fireEvent.click(link, { metaKey: true })).toBe(true)
    vi.unstubAllGlobals()
  })

  it("stay in the app on a modified click in an installed app, which has no browser tab to give", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }))
    const openFile = vi.fn<OpenFile>(() => true)
    const link = renderLink(openFile)
    expect(fireEvent.click(link, { metaKey: true })).toBe(false)
    expect(openFile).toHaveBeenCalledWith("/workspace/report.md", "chat-1")
    vi.unstubAllGlobals()
  })
})
