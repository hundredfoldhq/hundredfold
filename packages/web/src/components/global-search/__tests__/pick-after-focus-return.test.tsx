import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useRef, useState } from "react"
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn() }))

vi.mock("@/lib/search-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/search-api")>()
  return { ...actual, searchGlobal: mocks.searchGlobal }
})
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))

import { GlobalSearch } from "@/components/global-search"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"

const OLD_CHAT = sessionPath("old-chat")

/** The chat page in miniature: the pane in front holds the composer, and focus landing in a pane selects its chat,
 *  which is a navigation to that chat unless the route already names it. That is what a dialog's return of focus does
 *  when it hands focus back to it. */
function PaneAndPalette() {
  const navigate = useNavigate()
  const location = useLocation()
  const current = useRef(location.pathname + location.search)
  current.current = location.pathname + location.search
  // Left mounted once it closes, as the app leaves it (page-layout.tsx): a pick waits for the dialog's own exit.
  const [palette, setPalette] = useState(false)
  return (
    <>
      <div data-testid="location">{location.pathname + location.search}</div>
      <textarea data-testid="old-pane-composer" onFocus={() => { if (current.current !== OLD_CHAT) void navigate(OLD_CHAT) }} />
      <button type="button" data-testid="open-palette" onClick={() => setPalette(true)}>open</button>
      {palette && <GlobalSearch initialOpen />}
    </>
  )
}

const rows = [
  searchResult({ kind: "session", id: "picked-chat", title: "The chat to pick", preview: { title: "The chat to pick", excerpt: "", url: "/" }, url: "/" }),
  searchResult({ kind: "todo", id: "AAA-1", title: "A todo", preview: { title: "A todo", excerpt: "", url: "/todos/AAA-1" }, url: "/todos/AAA-1" }),
  searchResult({ kind: "note", id: "n-1", title: "A note", preview: { title: "A note", excerpt: "", url: "/notes/n-1" }, url: "/notes/n-1" }),
  searchResult({ kind: "employee", id: "some-employee", title: "An agent", preview: { title: "An agent", excerpt: "", url: "/org/some-employee" }, url: "/org/some-employee" }),
]

async function openFromTheComposer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[OLD_CHAT]}>
        <PaneAndPalette />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const composer = screen.getByTestId("old-pane-composer")
  composer.focus()
  fireEvent.click(screen.getByTestId("open-palette"))
  await screen.findByRole("dialog")
  fireEvent.change(searchField(), { target: { value: "match" } })
  await screen.findByTestId("search-row-session:picked-chat")
  return composer
}

describe("picking a quick open result when the dialog hands focus back to the chat you were on", () => {
  beforeEach(() => {
    localStorage.clear()
    mocks.searchGlobal.mockReset()
    mocks.searchGlobal.mockResolvedValue(searchResponse({ results: rows }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(Element.prototype, "getAnimations")
  })

  it("ends on the picked chat after Enter, not back on the old one", async () => {
    const composer = await openFromTheComposer()
    fireEvent.keyDown(searchField(), { key: "Enter" })

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat")))
    // The return of focus did land on the old pane's composer: this is the race, not a quiet path.
    await waitFor(() => expect(document.activeElement).toBe(composer))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat"))
  })

  it("ends on the picked chat after a click on its row", async () => {
    const composer = await openFromTheComposer()
    fireEvent.click(screen.getByTestId("search-row-session:picked-chat"))

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat")))
    await waitFor(() => expect(document.activeElement).toBe(composer))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat"))
  })

  /* A busy page draws late. The return of focus waits on a frame (two after a scripted click, which React Aria reads
   * as virtual), so the pick has to wait for those frames however long they take, not for a time that passes anyway. */
  it.each([
    ["Enter", () => fireEvent.keyDown(searchField(), { key: "Enter" })],
    ["a click", () => fireEvent.click(screen.getByTestId("search-row-session:picked-chat"))],
  ])("waits for a late return of focus after %s", async (_name, pick) => {
    const composer = await openFromTheComposer()
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => window.setTimeout(() => draw(performance.now()), 200))
    pick()

    await waitFor(() => expect(document.activeElement).toBe(composer))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat"))
  })

  /* And a busy page finishes the dialog's exit late. A navigation made while the box is still up is undone by the
   * focus that comes back after it, so no clock short of a real hang may stand in for the exit. */
  it("waits for a slow exit", async () => {
    const composer = await openFromTheComposer()
    const exit = new Promise<void>(resolve => setTimeout(resolve, 900))
    Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, value: () => [{ finished: exit, playState: "running" }] })
    fireEvent.click(screen.getByTestId("search-row-session:picked-chat"))

    await waitFor(() => expect(document.activeElement).toBe(composer))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat"))
  })

  it.each([
    ["a Todo", "search-row-todo:AAA-1", "/todos/AAA-1"],
    ["a Note", "search-row-note:n-1", "/notes/n-1"],
    ["an agent", "search-row-employee:some-employee", "/org/some-employee"],
  ])("still opens %s", async (_name, testId, path) => {
    await openFromTheComposer()
    fireEvent.click(screen.getByTestId(testId))

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(path))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(path)
  })

  it("runs the navigation once, after the dialog has gone", async () => {
    await openFromTheComposer()
    fireEvent.click(screen.getByTestId("search-row-session:picked-chat"))
    // Not on the click: the palette is still closing, with its focus still to be returned.
    expect(screen.getByTestId("location").textContent).toBe(OLD_CHAT)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat")))
  })
})
