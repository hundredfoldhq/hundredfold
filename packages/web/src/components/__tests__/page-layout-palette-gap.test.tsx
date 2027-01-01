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
  // The field comes later than the palette: its dialog is a chunk of its own, and a few renders.
  const field = { shown: true, show: () => {} }
  hold()
  return { state, hold, field }
})
const newChat = vi.fn()
const nextSession = vi.fn()
const deleteSession = vi.fn()

vi.mock("@/lib/api", () => ({
  api: { getOnboarding: (...args: unknown[]) => getOnboarding(...args) },
}))

vi.mock("../global-search", async () => {
  const { useState } = await import("react")
  function Field({ seed, take }: { seed: string; take: () => string }) {
    const [value, setValue] = useState(seed)
    return <input aria-label="palette field" autoFocus value={value} readOnly onFocus={() => setValue(current => current + take())} />
  }
  return {
    GlobalSearch: ({ initialQuery, initialMode, takeTypedAhead }: { initialQuery?: string; initialMode?: string; takeTypedAhead: () => string }) => {
      const [shown, setShown] = useState(chunk.field.shown)
      chunk.field.show = () => setShown(true)
      if (!chunk.state.open) throw chunk.state.loaded
      return (
        <div data-testid="global-search" data-initial-mode={initialMode ?? ""}>
          {shown ? <Field seed={initialQuery ?? ""} take={takeTypedAhead} /> : null}
        </div>
      )
    },
  }
})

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
const fieldValue = async () => (await screen.findByLabelText<HTMLInputElement>("palette field")).value

beforeEach(() => {
  localStorage.clear()
  getOnboarding.mockReset()
  getOnboarding.mockResolvedValue({ onboarded: true, needed: false })
  chunk.hold()
  chunk.field.shown = true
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
    // F1 seeds the command list with >; the text follows it, the Backspace having taken the k back, and e being typed after.
    expect(await fieldValue()).toBe(">new e")
    expect(screen.getByTestId("global-search").getAttribute("data-initial-mode")).toBe("commands")
    // The field has the keyboard now: the keys are its own, and none is held back from it.
    expect(fireEvent.keyDown(screen.getByLabelText("palette field"), { key: "x" })).toBe(true)
  })

  it("are still held after the palette has mounted, until its field takes the focus", async () => {
    chunk.field.shown = false
    renderLayout()
    const draft = screen.getByLabelText("draft")
    draft.focus()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    type("ab")
    await act(async () => { chunk.state.release() })
    await screen.findByTestId("global-search")
    // The palette is here but its field is not: these two letters used to go to the page, or nowhere.
    expect(fireEvent.keyDown(draft, { key: "c" })).toBe(false)
    expect(fireEvent.keyDown(draft, { key: "d" })).toBe(false)
    await act(async () => { chunk.field.show() })
    expect(await fieldValue()).toBe("abcd")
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
    expect(await fieldValue()).toBe(">")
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

  it("are left to the field of a palette opened again, which takes the focus as it mounts", async () => {
    renderLayout()
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await act(async () => { chunk.state.release() })
    await screen.findByLabelText("palette field")
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    expect(screen.queryByLabelText("palette field")).toBeNull()

    // Nothing is left to load: the field has the focus before the palette's own effects have run.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    const field = await screen.findByLabelText("palette field")
    expect(document.activeElement).toBe(field)
    expect(fireEvent.keyDown(field, { key: "x" })).toBe(true)
    expect(fireEvent.keyDown(field, { key: "Backspace" })).toBe(true)
    // Escape is the dialog's to answer once there is a field: nothing here closes the palette over its head.
    fireEvent.keyDown(field, { key: "Escape" })
    expect(screen.queryByLabelText("palette field")).not.toBeNull()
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
