import "@/test/preload-dialogs"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Link, RouterProvider, createMemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { preloadDialogPopup } from "@/components/ui/dialog"
import { PhoneAdd } from "../editors/add-menu"
import { EditorHost } from "../editors/editor-host"

/* A phone's Add sheet is held by no editor host, so what is typed into it is told to the page's guard another way. The editor
 * itself is the real dialog; what it is made of (the entries, the calendar's writes) is not what is looked at here. */

const typed = vi.hoisted(() => ({ changed: true }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("../editors/entry-editor", async () => {
  const { CalendarDialog: Dialog } = await import("../editors/calendar-dialog")
  return {
    EntryList: ({ onPick }: { onPick: (entry: string) => void }) => <button type="button" onClick={() => onPick("block")}>Block time</button>,
    EntryEditor: ({ onClose }: { onClose: () => void }) => <Dialog title="Block time" sheet onClose={onClose} changed={typed.changed}><p>The form</p></Dialog>,
  }
})

afterEach(cleanup)
beforeAll(() => preloadDialogPopup(), 20_000)

function mount() {
  const router = createMemoryRouter([
    { path: "/calendar", element: <EditorHost page><PhoneAdd day="2026-03-06" owner={undefined} zone="UTC" calendarZone="UTC" onTodo={() => {}} /><Link to="/todos">Todos</Link></EditorHost> },
    { path: "/todos", element: <p>Todos page</p> },
  ], { initialEntries: ["/calendar"] })
  render(<RouterProvider router={router} />)
  return router
}

const openForm = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Add to the calendar" }))
  fireEvent.click(await screen.findByRole("button", { name: "Block time" }))
  await screen.findByRole("dialog", { name: "Block time" })
}

describe("leaving the calendar from a phone's Add sheet", () => {
  it("asks once what was typed into it would be lost, and Stay keeps the sheet", async () => {
    typed.changed = true
    const router = mount()
    await openForm()
    fireEvent.click(screen.getByRole("link", { name: "Todos", hidden: true }))
    expect(await screen.findByRole("alertdialog", { name: "Leave the calendar?" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Stay" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect(router.state.location.pathname).toBe("/calendar")
    expect(screen.getByRole("dialog", { name: "Block time" })).toBeTruthy()
  })

  it("asks nothing of a sheet nobody has typed into", async () => {
    typed.changed = false
    const router = mount()
    await openForm()
    fireEvent.click(screen.getByRole("link", { name: "Todos", hidden: true }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })

  it("asks nothing once the sheet has been closed", async () => {
    typed.changed = true
    const router = mount()
    await openForm()
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Block time" }), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Block time" })).toBeNull())
    fireEvent.click(screen.getByRole("link", { name: "Todos" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/todos"))
    expect(screen.queryByRole("alertdialog")).toBeNull()
  })
})
