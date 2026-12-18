import "@/test/preload-menus"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkspaceInfo } from "@/lib/api"
import { WorkspaceSwitcher } from "./workspace-menu"

const loads = vi.hoisted(() => ({ count: 0 }))

vi.mock("./create-workspace-dialog", () => {
  loads.count += 1
  return { CreateWorkspaceDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="New workspace" /> : null) }
})

vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({
    data: [{ id: "main", name: "hundredfold", displayName: "Main company", port: 7777, running: true, current: true, switchUrl: "https://machine.example.ts.net/" }] as WorkspaceInfo[],
  }),
  useStartWorkspace: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
}))

describe("browser workspace switcher preloading", () => {
  it("loads the create workspace dialog when the pointer enters Add workspace", async () => {
    render(<WorkspaceSwitcher />)

    fireEvent.pointerDown(screen.getByRole("button", { name: /switch workspace/i }), { button: 0, ctrlKey: false })
    const add = await screen.findByRole("menuitem", { name: /add workspace/i })
    expect(loads.count).toBe(0)

    fireEvent.pointerEnter(add)
    await waitFor(() => expect(loads.count).toBe(1))
  })
})
