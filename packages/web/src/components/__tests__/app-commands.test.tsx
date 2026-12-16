import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TodosTabOpenContext } from "@/components/chat/file-open-context"
import { resetCommandPressMemory } from "@/lib/commands/dispatcher"
import { resetCommandRegistry, runCommand, useRegisterCommands } from "@/lib/commands/registry"
import { closeShortcutOverlay } from "@/lib/shortcut-overlay-store"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"
import { ShellSectionProvider, type ShellSection } from "@/components/shell/shell-section"
import { AppCommands } from "../app-commands"
import { CommandDispatcher } from "../command-dispatcher"
import { SearchOverlayProvider, useSearchOverlay } from "../search-overlay-context"

/** Shows what the shell's commands did: where the route went and what the palette was asked for. */
function Probe() {
  const location = useLocation()
  const { request, isOpen, openSearch, closeSearch, notifyClosed } = useSearchOverlay()
  return (
    <div>
      <div data-testid="route">{location.pathname}</div>
      <div data-testid="route-search">{location.search}</div>
      <div data-testid="request" data-mode={request?.mode ?? ""} data-query={request?.query ?? ""} data-scope={request?.scope ?? ""} data-open={String(isOpen)} />
      <button onClick={() => openSearch({ mode: "commands", query: "new" })}>commands with text</button>
      <button onClick={() => openSearch({ mode: "commands", query: ">new" })}>commands with prefix</button>
      <button onClick={() => openSearch({ scope: "todo", query: "r" })}>scoped</button>
      <button onClick={closeSearch}>close</button>
      <button onClick={notifyClosed}>palette closed itself</button>
    </div>
  )
}

function PageOwner({ run }: { run: () => void }) {
  useRegisterCommands({ "close-overlay": { run } })
  return null
}

function renderShell(extra?: React.ReactNode, openTodosTab: (() => void) | null = null, at = "/chat") {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <TodosTabOpenContext.Provider value={openTodosTab}>
        <SearchOverlayProvider>
          <CommandDispatcher />
          <AppCommands />
          <Probe />
          {extra}
        </SearchOverlayProvider>
      </TodosTabOpenContext.Provider>
    </MemoryRouter>,
  )
}

const request = () => screen.getByTestId("request")
const asDesktopApp = () => { window.__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform: "linux" } as HundredfoldNativeBridge }

beforeEach(() => {
  resetCommandRegistry()
  resetCommandPressMemory()
  closeShortcutOverlay()
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64")
})
afterEach(() => {
  delete window.__HUNDREDFOLD_NATIVE__
  closeShortcutOverlay()
  vi.restoreAllMocks()
})

describe("the palette's two doors", () => {
  it("opens Quick Open on Mod+K in a browser, and the command list, seeded with >, on F1", () => {
    renderShell()
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(request().getAttribute("data-mode")).toBe("quick")
    expect(request().getAttribute("data-query")).toBe("")
    expect(request().getAttribute("data-open")).toBe("true")

    fireEvent.keyDown(window, { key: "F1" })
    expect(request().getAttribute("data-mode")).toBe("commands")
    expect(request().getAttribute("data-query")).toBe(">")
  })

  it("opens them on Mod+P and Mod+Shift+P in the desktop app, and Mod+P is nothing in a browser", () => {
    renderShell()
    fireEvent.keyDown(window, { key: "p", ctrlKey: true })
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true })
    expect(request().getAttribute("data-mode")).toBe("")

    asDesktopApp()
    // The binding set follows the host at press time.
    fireEvent.keyDown(window, { key: "p", ctrlKey: true })
    expect(request().getAttribute("data-mode")).toBe("quick")
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true })
    expect(request().getAttribute("data-mode")).toBe("commands")
  })

  it("runs the same through the menu event", () => {
    asDesktopApp()
    renderShell()
    act(() => { window.dispatchEvent(new CustomEvent("hundredfold:menu-shortcut", { detail: "show-commands" })) })
    expect(request().getAttribute("data-mode")).toBe("commands")
  })

  it("toggles Quick Open: the key that opened the palette closes it, and the palette closing itself reopens on the next key", () => {
    renderShell()
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(request().getAttribute("data-open")).toBe("true")
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(request().getAttribute("data-open")).toBe("false")
    expect(request().getAttribute("data-mode")).toBe("")

    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    fireEvent.click(screen.getByRole("button", { name: "palette closed itself" }))
    expect(request().getAttribute("data-open")).toBe("false")
    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    expect(request().getAttribute("data-open")).toBe("true")
  })

  it("seeds the command list with > whatever else is asked, and keeps a scope and a seed for Quick Open", () => {
    renderShell()
    fireEvent.click(screen.getByRole("button", { name: "commands with text" }))
    expect(request().getAttribute("data-query")).toBe(">new")
    fireEvent.click(screen.getByRole("button", { name: "commands with prefix" }))
    expect(request().getAttribute("data-query")).toBe(">new")
    fireEvent.click(screen.getByRole("button", { name: "scoped" }))
    expect(request().getAttribute("data-mode")).toBe("quick")
    expect(request().getAttribute("data-scope")).toBe("todo")
    expect(request().getAttribute("data-query")).toBe("r")
    fireEvent.click(screen.getByRole("button", { name: "close" }))
    expect(request().getAttribute("data-mode")).toBe("")
  })
})

describe("the commands any page can run", () => {
  it("opens Settings on Mod+,", () => {
    renderShell()
    fireEvent.keyDown(window, { key: ",", ctrlKey: true })
    expect(screen.getByTestId("route").textContent).toBe("/settings")
  })

  it("opens Todos in place where the chat page offers it, and as the page elsewhere", () => {
    const inPlace = vi.fn()
    const chat = renderShell(null, inPlace)
    act(() => { runCommand("open-todos") })
    expect(inPlace).toHaveBeenCalledOnce()
    expect(screen.getByTestId("route").textContent).toBe("/chat")
    chat.unmount()

    renderShell()
    act(() => { runCommand("open-todos") })
    expect(screen.getByTestId("route").textContent).not.toBe("/chat")
  })

  it.each([
    ["open-statistics", "/statistics", ""],
    ["statistics-7d", "/statistics", "?range=7d"],
    ["statistics-30d", "/statistics", ""],
    ["statistics-90d", "/statistics", "?range=90d"],
  ] as const)("opens Statistics with %s, the default range left out of the address", (id, path, search) => {
    renderShell()
    act(() => { runCommand(id) })
    expect(screen.getByTestId("route").textContent).toBe(path)
    expect(screen.getByTestId("route-search").textContent).toBe(search)
  })

  it("on the Statistics screen, a range command changes only the range", () => {
    renderShell(null, null, "/statistics?range=90d&bucket=week&engine=claude&hide=cacheRead")
    act(() => { runCommand("statistics-7d") })
    expect(screen.getByTestId("route-search").textContent).toBe("?range=7d&bucket=week&engine=claude&hide=cacheRead")
    act(() => { runCommand("statistics-30d") })
    expect(screen.getByTestId("route-search").textContent).toBe("?bucket=week&engine=claude&hide=cacheRead")
    act(() => { runCommand("open-statistics") })
    expect(screen.getByTestId("route-search").textContent).toBe("?bucket=week&engine=claude&hide=cacheRead")
  })

  it("from a chat, starts from the open Statistics tab's address, so its filters and split are kept", () => {
    const address = "/statistics?bucket=week&engine=claude&split=account"
    const shell: ShellSection = { section: "/", pick: () => {}, addressOf: (href) => (href === "/statistics" ? address : href) }
    const inWorkspace = () => render(
      <ShellSectionProvider value={shell}>
        <MemoryRouter initialEntries={["/"]}>
          <SearchOverlayProvider><AppCommands /><Probe /></SearchOverlayProvider>
        </MemoryRouter>
      </ShellSectionProvider>,
    )
    const { unmount } = inWorkspace()
    act(() => { runCommand("open-statistics") })
    expect(screen.getByTestId("route").textContent).toBe("/statistics")
    expect(screen.getByTestId("route-search").textContent).toBe("?bucket=week&engine=claude&split=account")
    unmount()
    inWorkspace()
    act(() => { runCommand("statistics-7d") })
    expect(screen.getByTestId("route-search").textContent).toBe("?bucket=week&engine=claude&split=account&range=7d")
  })

  it("a range command replaces a custom range", () => {
    renderShell(null, null, "/statistics?from=2026-10-01&to=2026-10-31")
    act(() => { runCommand("statistics-90d") })
    expect(screen.getByTestId("route-search").textContent).toBe("?range=90d")
  })

  it("reloads the window, in the desktop app only", () => {
    const reload = vi.fn()
    const original = window.location
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } })
    try {
      renderShell()
      fireEvent.keyDown(window, { key: "r", ctrlKey: true })
      expect(reload).not.toHaveBeenCalled()
      asDesktopApp()
      fireEvent.keyDown(window, { key: "r", ctrlKey: true })
      expect(reload).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original })
    }
  })
})

describe("the keyboard shortcuts card", () => {
  const card = () => screen.queryByRole("complementary", { name: "Keyboard shortcuts" })

  it("opens on ? and on Mod+K Mod+S, toggles on ?, and lists the live commands' keys", async () => {
    renderShell()
    expect(card()).toBeNull()

    fireEvent.keyDown(window, { key: "?", shiftKey: true })
    const shown = await screen.findByRole("complementary", { name: "Keyboard shortcuts" })
    expect(shown.textContent).toContain("Ctrl+K Ctrl+S")
    expect(shown.textContent).toContain("Quick Open")

    fireEvent.keyDown(window, { key: "?", shiftKey: true })
    await waitFor(() => expect(card()).toBeNull())

    fireEvent.keyDown(window, { key: "k", ctrlKey: true })
    fireEvent.keyDown(window, { key: "s", ctrlKey: true })
    expect(await screen.findByRole("complementary", { name: "Keyboard shortcuts" })).toBeTruthy()
  })

  it("closes on Escape, and Escape is nobody's while it is closed", async () => {
    renderShell()
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(true)
    fireEvent.keyDown(window, { key: "?", shiftKey: true })
    await screen.findByRole("complementary", { name: "Keyboard shortcuts" })
    expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(false)
    await waitFor(() => expect(card()).toBeNull())
  })

  it("leaves Escape to a page that registers it, as the chat page does for its menus", () => {
    const run = vi.fn()
    renderShell(<PageOwner run={run} />)
    fireEvent.keyDown(window, { key: "Escape" })
    expect(run).toHaveBeenCalledOnce()
  })
})
