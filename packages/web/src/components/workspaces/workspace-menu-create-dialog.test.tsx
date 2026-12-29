import "@/test/preload-menus"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkspaceInfo } from "@/lib/api"
import { WorkspaceSwitcher } from "./workspace-menu"

const workspaces: WorkspaceInfo[] = [
  { id: "main", name: "hundredfold", displayName: "Main company", port: 7777, running: true, current: true, switchUrl: "https://machine.example.ts.net/" },
]

vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({ data: workspaces }),
  useStartWorkspace: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
}))

describe("browser workspace switcher", () => {
  it("opens the create workspace dialog from Add workspace", async () => {
    render(<WorkspaceSwitcher />)

    fireEvent.pointerDown(screen.getByRole("button", { name: /switch workspace/i }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole("menuitem", { name: /add workspace/i }))

    expect(await screen.findByRole("dialog", { name: /new workspace/i })).toBeTruthy()
  })
})
