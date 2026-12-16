import { act, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const getOnboarding = vi.fn()
// The palette while its chunk is still in flight: the mounted palette suspends until a test lets it through, which is
// the gap between the key that opens it and its input taking the focus.
const chunk = vi.hoisted(() => {
  const state = { open: false, loaded: Promise.resolve(), release: () => {} }
  const hold = () => {
    state.open = false
    state.loaded = new Promise<void>(resolve => { state.release = () => { state.open = true; resolve() } })
  }
  hold()
  return { state, hold }
})
const newChat = vi.fn()
const nextSession = vi.fn()
const deleteSession = vi.fn()

vi.mock("@/lib/api", () => ({
  api: { getOnboarding: (...args: unknown[]) => getOnboarding(...args) },
}))

vi.mock("../global-search", () => ({
  GlobalSearch: ({ initialQuery, initialMode }: { initialQuery?: string; initialMode?: string }) => {
    if (!chunk.state.open) throw chunk.state.loaded
    return <div data-testid="global-search" data-initial-query={initialQuery ?? ""} data-initial-mode={initialMode ?? ""} />
  },
}))

vi.mock("../live-stream-widget", () => ({ LiveStreamWidget: () => null }))
vi.mock("../onboarding-wizard", () => ({ OnboardingWizard: () => null }))

import { resetCommandPressMemory } from "@/lib/commands/dispatcher"
import { resetCommandRegistry, useRegisterCommands } from "@/lib/commands/registry"
import { PageLayout } from "../page-layout"

function Page() {
  useRegisterCommands({ "new-chat": { run: newChat }, "next-session": { run: nextSession }, "delete-session": { run: deleteSession } })
  return <div>Page content<textarea aria-label="draft" /></div>
}

function renderLayout() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PageLayout chromeless><Page /></PageLayout>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const type = (text: string) => { for (const key of text) fireEvent.keyDown(window, { key }) }

beforeEach(() => {
  localStorage.clear()
  getOnboarding.mockReset()
  getOnboarding.mockResolvedValue({ onboarded: true, needed: false })
  chunk.hold()
  resetCommandRegistry()
  resetCommandPressMemory()
  newChat.mockReset()
  nextSession.mockReset()
  deleteSession.mockReset()
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel")
})
afterEach(() => { vi.restoreAllMocks() })

describe("keys typed between opening the palette and its chunk arriving", () => {
  it("run no page shortcut, whatever opened it, and are the palette's text once it has mounted", async () => {
    renderLayout()
    fireEvent.keyDown(window, { key: "F1" })
    // The palette has been asked for, and its chunk is still in flight.
    expect(screen.queryByTestId("global-search")).toBeNull()
    type("new k")
    fireEvent.keyDown(window, { key: "Backspace" })
    fireEvent.keyDown(window, { key: "e" })
    expect(newChat).not.toHaveBeenCalled()
    expect(nextSession).not.toHaveBeenCalled()
    expect(deleteSession).not.toHaveBeenCalled()

    await act(async () => { chunk.state.release() })
    const search = await screen.findByTestId("global-search")
    // F1 seeds the command list with >; the text follows it, the Backspace having taken the k back, and e being typed after.
    expect(search.getAttribute("data-initial-query")).toBe(">new e")
    expect(search.getAttribute("data-initial-mode")).toBe("commands")
  })

  it("are kept out of a page field that has the focus: they belong to the palette", async () => {
    renderLayout()
    const draft = screen.getByLabelText("draft")
    draft.focus()
    fireEvent.keyDown(window, { key: "F1" })
    // fireEvent returns false when the key was cancelled, so the letter never reaches the field.
    expect(fireEvent.keyDown(draft, { key: "n" })).toBe(false)
    expect(fireEvent.keyDown(draft, { key: "Backspace" })).toBe(false)
    // Keys the palette does not take stay the field's own.
    expect(fireEvent.keyDown(draft, { key: "Enter" })).toBe(true)
    expect(fireEvent.keyDown(draft, { key: "v", metaKey: true })).toBe(true)
    await act(async () => { chunk.state.release() })
    expect((await screen.findByTestId("global-search")).getAttribute("data-initial-query")).toBe(">")
  })

  it("leave the key that opened the palette closing it, and Escape closing it, while it loads", async () => {
    renderLayout()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    type("j")
    expect(nextSession).not.toHaveBeenCalled()
    // Escape on a palette that has not shown yet closes it: it never appears afterwards.
    fireEvent.keyDown(window, { key: "Escape" })
    await act(async () => { chunk.state.release() })
    expect(screen.queryByTestId("global-search")).toBeNull()

    // Quick Open's own key toggles it: the second press closes what the first opened, before its chunk has arrived.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => { chunk.state.release() })
    expect(screen.queryByTestId("global-search")).toBeNull()
    expect(nextSession).not.toHaveBeenCalled()
  })

  it("run the page's keys again once the palette has closed", async () => {
    renderLayout()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    // Mod+K arms its chord prefix every time, so a click or a blur ends the wait before the page's own keys.
    fireEvent.blur(window)
    type("n")
    expect(newChat).toHaveBeenCalledOnce()
  })
})
