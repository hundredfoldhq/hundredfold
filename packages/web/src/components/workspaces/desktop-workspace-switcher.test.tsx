import "@/test/preload-menus"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { NativeGatewayProbe, NativeGatewayProfilesSnapshot } from "@/lib/native-gateway-profiles"
import { DesktopWorkspaceSwitcher } from "./desktop-workspace-switcher"

let snapshot: NativeGatewayProfilesSnapshot
const listeners = new Set<() => void>()
const select = vi.fn()
const remove = vi.fn()
const probe = vi.fn<(id: string) => Promise<NativeGatewayProbe>>()
const dismissNotice = vi.fn()
const workspaces = vi.fn<() => { data?: Array<Record<string, unknown>> }>()

vi.mock("@/lib/native-gateway-bootstrap", () => ({
  nativeGatewayProfiles: () => ({
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    snapshot: () => snapshot,
    select,
    remove,
    probe,
    dismissNotice,
  }),
}))
vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => workspaces(),
  useStartWorkspace: () => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined }),
}))
vi.mock("@/components/auth/native-pairing-screen", () => ({
  NativePairingDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="Add gateway dialog" /> : null),
}))
vi.mock("./create-workspace-dialog", () => ({ CreateWorkspaceDialog: () => null }))

function native(activeId = "a", extra: Partial<NativeGatewayProfilesSnapshot> = {}) {
  snapshot = {
    profiles: [
      { id: "a", origin: "http://127.0.0.1:7779", name: "Alpha", deviceId: "d1" },
      { id: "b", origin: "http://127.0.0.1:7780", name: "Beta", deviceId: "d2" },
      { id: "c", origin: "http://127.0.0.1:7781", name: "Gamma", deviceId: "d3" },
    ],
    activeId,
    generation: 1,
    status: "ready",
    activeReachable: true,
    ...extra,
  }
}

/** The native switcher loads lazily, so its trigger arrives a tick after the first render. */
async function openMenu() {
  fireEvent.pointerDown(await screen.findByTestId("workspace-switcher-title"), { button: 0, ctrlKey: false })
}

describe("DesktopWorkspaceSwitcher", () => {
  beforeEach(() => {
    listeners.clear()
    for (const mock of [select, remove, probe, dismissNotice]) mock.mockReset()
    probe.mockResolvedValue("online")
  })
  afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__ })

  describe("in the native app", () => {
    beforeEach(() => { window.__HUNDREDFOLD_NATIVE__ = {} as never })

    it("names the current gateway at the top and follows a switch", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      expect((await screen.findByTestId("workspace-switcher-title")).textContent).toBe("Alpha")
      native("b")
      act(() => listeners.forEach((listener) => listener()))
      expect(screen.getByTestId("workspace-switcher-title").textContent).toBe("Beta")
    })

    it("lists the paired gateways with the current one marked and Add gateway last", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      expect(await screen.findByText("Current workspace")).toBeTruthy()
      expect(screen.getByRole("menuitem", { name: /open beta/i })).toBeTruthy()
      expect(screen.getByRole("menuitem", { name: /open gamma/i })).toBeTruthy()
      expect(screen.getByRole("menuitem", { name: /add gateway/i })).toBeTruthy()
    })

    it("switches to the chosen gateway", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      fireEvent.click(await screen.findByRole("menuitem", { name: /open beta/i }))
      await waitFor(() => expect(select).toHaveBeenCalledWith("b"))
    })

    it("opens the pairing flow from Add gateway", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      fireEvent.click(await screen.findByRole("menuitem", { name: /add gateway/i }))
      expect(await screen.findByRole("dialog", { name: "Add gateway dialog" })).toBeTruthy()
    })

    it("removes a paired gateway from its row, never the current one", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      fireEvent.click(await screen.findByRole("button", { name: /remove gamma/i }))
      expect(remove).toHaveBeenCalledWith("c")
      expect(screen.queryByRole("button", { name: /remove alpha/i })).toBeNull()
    })

    it("removing a gateway with a real pointer press never also opens it", async () => {
      native("a")
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      const button = await screen.findByRole("button", { name: /remove gamma/i })
      // A pointer press is pointerdown, pointerup, then click: the row must see none of it.
      fireEvent.pointerDown(button, { pointerType: "mouse", button: 0 })
      fireEvent.mouseDown(button, { button: 0 })
      fireEvent.pointerUp(button, { pointerType: "mouse", button: 0 })
      fireEvent.mouseUp(button, { button: 0 })
      fireEvent.click(button)
      expect(remove).toHaveBeenCalledWith("c")
      expect(select).not.toHaveBeenCalled()
    })

    it("asks the other gateways whether they answer when the menu opens, and says so", async () => {
      native("a")
      probe.mockImplementation(async (id) => (id === "b" ? "online" : "offline"))
      render(<DesktopWorkspaceSwitcher />)
      await screen.findByTestId("workspace-switcher-title")
      expect(probe).not.toHaveBeenCalled()
      await openMenu()
      await waitFor(() => expect(probe).toHaveBeenCalledTimes(2))
      expect(probe).not.toHaveBeenCalledWith("a")
      // Beta answers and stays in the list; Gamma does not and moves behind the offline disclosure.
      expect(await screen.findByRole("menuitem", { name: /open beta/i })).toBeTruthy()
      expect(await screen.findByRole("menuitem", { name: /1 offline/i })).toBeTruthy()
      expect(screen.queryByRole("menuitem", { name: /gamma/i })).toBeNull()
    })

    it("keeps Remove on a gateway that does not answer, which is the one most likely to be removed", async () => {
      native("a")
      probe.mockImplementation(async (id) => (id === "b" ? "online" : "offline"))
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      fireEvent.click(await screen.findByRole("menuitem", { name: /1 offline/i }))
      // Gamma reads Offline, can still be tried, and can be removed.
      expect(await screen.findByText("Offline")).toBeTruthy()
      expect(screen.getByRole("menuitem", { name: /start gamma/i })).toBeTruthy()
      const button = screen.getByRole("button", { name: /remove gamma/i })
      fireEvent.pointerDown(button, { pointerType: "mouse", button: 0 })
      fireEvent.pointerUp(button, { pointerType: "mouse", button: 0 })
      fireEvent.click(button)
      expect(remove).toHaveBeenCalledWith("c")
      expect(select).not.toHaveBeenCalled()
    })

    it("never leaves the menu waiting on a gateway whose check has not answered", async () => {
      native("a")
      probe.mockImplementation(() => new Promise(() => {}))
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      // Both checks are still pending: the gateways are listed as usual and can be opened.
      fireEvent.click(await screen.findByRole("menuitem", { name: /open beta/i }))
      await waitFor(() => expect(select).toHaveBeenCalledWith("b"))
      expect(screen.queryByText("Pair again")).toBeNull()
    })

    it("tells a gateway that no longer accepts this app from one that is down", async () => {
      native("a")
      probe.mockImplementation(async (id) => (id === "b" ? "unpaired" : "online"))
      render(<DesktopWorkspaceSwitcher />)
      await openMenu()
      expect(await screen.findByText("Pair again")).toBeTruthy()
    })

    it("says so once when the app moved the person to another gateway", () => {
      native("b", { notice: "Switched to Beta because Alpha was removed." })
      render(<DesktopWorkspaceSwitcher />)
      expect(screen.getByTestId("workspace-notice").textContent).toContain("Switched to Beta")
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
      expect(dismissNotice).toHaveBeenCalledTimes(1)
    })
  })

  describe("in a browser", () => {
    it("shows nothing until the gateway has listed its current workspace", () => {
      workspaces.mockReturnValue({ data: undefined })
      const { container } = render(<DesktopWorkspaceSwitcher />)
      expect(container.textContent).toBe("")
      workspaces.mockReturnValue({ data: [{ id: "x", name: "x", displayName: "Other", port: 1, running: true, current: false, switchUrl: "https://x.example/" }] })
      expect(render(<DesktopWorkspaceSwitcher />).container.textContent).toBe("")
    })

    it("names the current workspace and offers the others as links", async () => {
      workspaces.mockReturnValue({
        data: [
          { id: "m", name: "main", displayName: "Main company", port: 7701, running: true, current: true, switchUrl: "https://machine.example/" },
          { id: "t", name: "team", displayName: "Team company", port: 7801, running: true, current: false, switchUrl: "https://machine.example:7801/" },
        ],
      })
      render(<DesktopWorkspaceSwitcher />)
      expect(screen.getByTestId("workspace-switcher-title").textContent).toBe("Main company")
      await openMenu()
      expect((await screen.findByRole("menuitem", { name: /open team company/i })).getAttribute("href")).toBe("https://machine.example:7801/")
      expect(screen.getByRole("menuitem", { name: /add workspace/i })).toBeTruthy()
    })
  })
})
