import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useRef, useState } from "react"
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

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
  const [palette, setPalette] = useState(false)
  return (
    <>
      <div data-testid="location">{location.pathname + location.search}</div>
      <textarea data-testid="old-pane-composer" onFocus={() => { if (current.current !== OLD_CHAT) void navigate(OLD_CHAT) }} />
      <button type="button" data-testid="open-palette" onClick={() => setPalette(true)}>open</button>
      {palette && <GlobalSearch initialOpen onClosed={() => setPalette(false)} />}
    </>
  )
}

const rows = [
  searchResult({ kind: "session", id: "picked-chat", title: "The chat to pick", preview: { title: "The chat to pick", excerpt: "", url: "/" }, url: "/" }),
  searchResult({ kind: "todo", id: "AAA-1", title: "A todo", preview: { title: "A todo", excerpt: "", url: "/todos/AAA-1" }, url: "/todos/AAA-1" }),
  searchResult({ kind: "note", id: "n-1", title: "A note", preview: { title: "A note", excerpt: "", url: "/notes/n-1" }, url: "/notes/n-1" }),
  searchResult({ kind: "employee", id: "some-employee", title: "An employee", preview: { title: "An employee", excerpt: "", url: "/org/some-employee" }, url: "/org/some-employee" }),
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
    await openFromTheComposer()
    fireEvent.click(screen.getByTestId("search-row-session:picked-chat"))

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat")))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(screen.getByTestId("location").textContent).toBe(sessionPath("picked-chat"))
  })

  it.each([
    ["a Todo", "search-row-todo:AAA-1", "/todos/AAA-1"],
    ["a Note", "search-row-note:n-1", "/notes/n-1"],
    ["an employee", "search-row-employee:some-employee", "/org/some-employee"],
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
