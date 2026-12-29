import "@/test/preload-menus"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"
import type { WorkspaceInfo } from "@/lib/api"
import { WorkspaceSwitcher } from "./workspace-menu"

/* The create dialog is its own chunk. When that chunk cannot be fetched (a stale tab after a deploy, or offline),
 * pressing Add workspace closes the dialog and says so on the notice surface; the page stays usable. */

const workspaces: WorkspaceInfo[] = [
  { id: "main", name: "hundredfold", displayName: "Main company", port: 7777, running: true, current: true, switchUrl: "https://machine.example.ts.net/" },
]

vi.mock("./create-workspace-dialog", () => {
  throw new Error("Failed to fetch dynamically imported module")
})

vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({ data: workspaces }),
  useStartWorkspace: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
}))

afterEach(() => {
  clearNoticeSink()
  vi.restoreAllMocks()
})

describe("browser workspace switcher when the create dialog cannot load", () => {
  it("says so, closes the dialog, and keeps the page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const notice = vi.fn()
    registerNoticeSink(notice)

    render(<><WorkspaceSwitcher /><p>the page</p></>)

    fireEvent.pointerDown(screen.getByRole("button", { name: /switch workspace/i }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole("menuitem", { name: /add workspace/i }))

    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    expect(notice).toHaveBeenCalledWith({
      title: "The create workspace dialog couldn't load. Reload the page and try again.",
      level: "error",
    })
    expect(screen.queryByTestId("create-workspace-loading")).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByText("the page")).toBeTruthy()
  })
})
