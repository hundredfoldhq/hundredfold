import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { queryKeys } from "@/lib/query-keys"

const getOrg = vi.fn()
const getSkills = vi.fn()

vi.mock("@/lib/api", () => ({
  api: {
    getOrg: (...args: unknown[]) => getOrg(...args),
    getSkills: (...args: unknown[]) => getSkills(...args),
  },
}))

import { ChatInput } from "../chat-input"
import { fakeWindow, installBridge, removeBridge } from "@/components/shell/window-chrome/__tests__/bridge"

function renderWithCachedQueries(inputProps: { isActive?: boolean; focusTrigger?: number; selectorSlot?: React.ReactNode; statusSlot?: React.ReactNode; terminalActionsSlot?: React.ReactNode } = {}, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Infinity,
        refetchOnMount: false,
      },
    },
  })
  client.setQueryData(queryKeys.org.all, {
    employees: [
      {
        name: "a-lead",
        displayName: "A Lead",
        department: "Operations",
        rank: "lead",
        engine: "claude",
      },
    ],
  })
  client.setQueryData(queryKeys.skills.all, [
    { name: "custom", description: "Custom skill" },
    { name: "sync", description: "Sync employee context" },
  ])
  seed?.(client)

  return render(
    <QueryClientProvider client={client}>
      <ChatInput
        disabled={false}
        loading={false}
        onSend={vi.fn()}
        onNewSession={vi.fn()}
        onStatusRequest={vi.fn()}
        {...inputProps}
      />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  getOrg.mockReset()
  getSkills.mockReset()
  getOrg.mockRejectedValue(new Error("raw org fetch should not run"))
  getSkills.mockRejectedValue(new Error("raw skills fetch should not run"))
})

describe("ChatInput query-backed menus", () => {
  it("keeps the model chip at its intrinsic width, shrinking only when Send would overflow", () => {
    renderWithCachedQueries({ selectorSlot: <span data-testid="model-chip">GPT-5.6 Sol</span> })

    const wrapper = screen.getByTestId("model-chip").parentElement!
    const classes = wrapper.className.split(/\s+/)
    // Sized by its content (never grows into the status area's leftover space)...
    expect(classes).not.toContain("flex-1")
    expect(classes).not.toContain("grow")
    // ...but allowed below that, so a cap wider than the row's free space cannot push Send off.
    expect(classes).toEqual(expect.arrayContaining(["min-w-0", "shrink", "overflow-hidden"]))
    expect(classes).not.toContain("shrink-0")
    // Its icon floor is sized from the composer, not the viewport, and stops at a narrow composer.
    expect(classes).toContain("@min-[198px]/composer:min-w-12")
  })

  it("steps the waiting-on status floors at the widths the fixed row leaves room for", () => {
    renderWithCachedQueries({
      selectorSlot: <span data-testid="model-chip">GPT-5.6 Sol</span>,
      statusSlot: <span data-testid="status">2 working</span>,
    })
    // 148px of fixed controls + the floors that apply (48px chip, then 24/40/72px status) + 2px slack.
    const classes = screen.getByTestId("status").parentElement!.className.split(/\s+/)
    expect(classes).toEqual(expect.arrayContaining([
      "@min-[222px]/composer:has-[>*]:min-w-6",
      "@min-[238px]/composer:has-[>*]:min-w-10",
      "@min-[270px]/composer:has-[>*]:min-w-[4.5rem]",
    ]))
  })

  it("drops the toolbar floors when the row also holds the CLI keys", () => {
    renderWithCachedQueries({
      selectorSlot: <span data-testid="model-chip">GPT-5.6 Sol</span>,
      statusSlot: <span data-testid="status">2 working</span>,
      terminalActionsSlot: <span>keys</span>,
    })
    expect(screen.getByTestId("model-chip").parentElement!.className).not.toMatch(/min-w-12/)
    expect(screen.getByTestId("status").parentElement!.className).not.toMatch(/has-\[>\*\]:min-w/)
  })

  it("populates @mentions and slash commands from the shared query cache", async () => {
    renderWithCachedQueries()

    const input = screen.getByPlaceholderText("Type a message...")
    fireEvent.change(input, { target: { value: "@a" } })
    expect(await screen.findByText("@a-lead")).toBeTruthy()

    fireEvent.change(input, { target: { value: "/cu" } })
    expect(await screen.findByText("/custom")).toBeTruthy()

    expect(getOrg).not.toHaveBeenCalled()
    expect(getSkills).not.toHaveBeenCalled()
  })

  it("names each @mention's department as the boards do: the display name, else the slug in words", async () => {
    renderWithCachedQueries({}, (client) => {
      client.setQueryData(queryKeys.org.all, {
        employees: [
          { name: "quest-lead", displayName: "Quest Lead", department: "side-project", rank: "manager", engine: "claude" },
          { name: "ops-lead", displayName: "Ops Lead", department: "field-ops", rank: "manager", engine: "claude" },
        ],
      })
      client.setQueryData(["departments"], [{ slug: "side-project", displayName: "Side Quests" }, { slug: "field-ops", displayName: null }])
    })

    fireEvent.change(screen.getByPlaceholderText("Type a message..."), { target: { value: "@" } })
    expect(await screen.findByText("Side Quests")).toBeTruthy()
    expect(screen.getByText("Field Ops")).toBeTruthy()
    expect(screen.queryByText("side-project")).toBeNull()
  })

  it.each([
    ["a browser", undefined, 740, false],
    ["a browser", undefined, 768, true],
    ["the desktop app", "linux", 700, false],
    ["the desktop app", "linux", 701, true],
  ] as const)("in %s (%s) at %ipx, a chat switch focuses the composer: %s", async (_where, platform, width, focuses) => {
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus")
    const before = window.innerWidth
    if (platform) installBridge(platform, fakeWindow().controls)
    window.innerWidth = width
    try {
      renderWithCachedQueries({ isActive: true, focusTrigger: 1 })
      await act(async () => { await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))) })
      expect(focus.mock.calls.length > 0).toBe(focuses)
    } finally {
      window.innerWidth = before
      removeBridge()
      focus.mockRestore()
    }
  })

  it("does not refocus a previously handled composer when its pane becomes active again", async () => {
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus")
    const view = renderWithCachedQueries({ isActive: true, focusTrigger: 1 })

    await waitFor(() => expect(focus).toHaveBeenCalledOnce())
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ChatInput
          disabled={false}
          loading={false}
          onSend={vi.fn()}
          onNewSession={vi.fn()}
          onStatusRequest={vi.fn()}
          isActive={false}
          focusTrigger={1}
        />
      </QueryClientProvider>,
    )
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ChatInput
          disabled={false}
          loading={false}
          onSend={vi.fn()}
          onNewSession={vi.fn()}
          onStatusRequest={vi.fn()}
          isActive
          focusTrigger={1}
        />
      </QueryClientProvider>,
    )

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(focus).toHaveBeenCalledOnce()
  })
  it("does not take focus on activation for a request raised before it mounted in an inactive pane", async () => {
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus")
    focus.mockClear()
    const view = renderWithCachedQueries({ isActive: false, focusTrigger: 1 })
    const active = (props: { isActive: boolean; focusTrigger: number }) => (
      <QueryClientProvider client={new QueryClient()}>
        <ChatInput disabled={false} loading={false} onSend={vi.fn()} onNewSession={vi.fn()} onStatusRequest={vi.fn()} {...props} />
      </QueryClientProvider>
    )
    view.rerender(active({ isActive: true, focusTrigger: 1 }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(focus).not.toHaveBeenCalled()

    // A request raised after it mounted is still its own.
    view.rerender(active({ isActive: true, focusTrigger: 2 }))
    await waitFor(() => expect(focus).toHaveBeenCalledOnce())
  })
})
