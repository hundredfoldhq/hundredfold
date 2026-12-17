import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useRef } from "react"
import { Link, MemoryRouter, RouterProvider, createMemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { CalendarDialog } from "../editors/calendar-dialog"
import { EditorHost, useEditor } from "../editors/editor-host"

afterEach(cleanup)
// The dialog's popup is a chunk of its own, which the first one in a run waits for.
beforeAll(() => preloadDialogPopup(), 20_000)

/** An editor as the calendar draws them: its form says when it has been changed (calendar-dialog.tsx). */
function Typing() {
  const anchor = useRef<HTMLButtonElement>(null)
  const editor = useEditor(anchor)
  const note = (words: string, changed: boolean) => (close: () => void) => <CalendarDialog title="Note" sheet={false} onClose={close} changed={changed}><p>{words}</p></CalendarDialog>
  return (
    <>
      <button ref={anchor} type="button" onClick={() => { editor.open(note("Typed", true)) }}>Change</button>
      <button type="button" onClick={() => { editor.open(note("Untouched", false)) }}>Open</button>
      <button type="button" onClick={() => { editor.open(note("Kept", false), { held: true }) }}>Keeps its own</button>
      <button type="button" onClick={() => { editor.open(note("Kept and typed in", true), { held: true }) }}>Keeps its own, changed</button>
    </>
  )
}

function mount(initial = "/calendar") {
  const router = createMemoryRouter([
    { path: "/calendar", element: <EditorHost page><Typing /><Link to="/calendar?day=2030-01-08">Next week</Link><Link to="/todos">Todos</Link></EditorHost> },
    { path: "/todos", element: <p>Todos page</p> },
  ], { initialEntries: [initial] })
  render(<RouterProvider router={router} />)
  return router
}

describe("leaving the calendar page with a changed editor", () => {
  it("asks, and Stay leaves the page and the editor as they were", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Change" }))
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    const question = await screen.findByRole("alertdialog", { name: "Leave the calendar?" })
    expect(question).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Stay" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(router.state.location.pathname).toBe("/calendar")
    expect(screen.getByRole("dialog", { name: "Note" }).textContent).toContain("Typed")
  })

  it("asks, and Leave goes to the other page", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Change" }))
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await screen.findByRole("alertdialog")
    fireEvent.click(screen.getByRole("button", { name: "Leave" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(await screen.findByText("Todos page")).toBeTruthy()
  })

  it("asks nothing of an editor that nobody has changed", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Open" }))
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("asks nothing of an editor that keeps what is in it by its own means", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Keeps its own" }))
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("asks nothing of one that keeps its own words even once it has been changed", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Keeps its own, changed" }))
    expect(screen.getByRole("dialog", { name: "Note" }).textContent).toContain("Kept and typed in")
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("asks nothing where no editor is open", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("asks nothing of a move that keeps the calendar where it is", async () => {
    const router = mount()
    fireEvent.click(screen.getByRole("button", { name: "Change" }))
    fireEvent.click(screen.getByRole("link", { name: "Next week" }))
    await waitFor(() => expect(router.state.location.search).toBe("?day=2030-01-08"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(screen.getByRole("dialog", { name: "Note" })).toBeTruthy()
  })

  it("has the browser ask before the tab is closed or reloaded, and only while an editor is changed", () => {
    mount()
    const closing = () => { const event = new Event("beforeunload", { cancelable: true }); act(() => { window.dispatchEvent(event) }); return event.defaultPrevented }
    expect(closing()).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Change" }))
    expect(closing()).toBe(true)
  })
})

describe("without a data router", () => {
  it("is drawn, and asks nothing", () => {
    render(<MemoryRouter><EditorHost page><Typing /></EditorHost></MemoryRouter>)
    fireEvent.click(screen.getByRole("button", { name: "Change" }))
    expect(screen.getByRole("dialog", { name: "Note" })).toBeTruthy()
  })
})
