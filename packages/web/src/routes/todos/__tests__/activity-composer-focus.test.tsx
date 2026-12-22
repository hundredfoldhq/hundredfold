import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import { OPERATOR_CAPABILITIES } from "@/lib/todo-capabilities"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"
import { CommentsSection } from "../task-page/activity"
import { clearComposerFocusRequests, requestComposerFocus } from "../task-page/composer-focus"

/* A request for the composer outlives the moment a reader who cannot comment has no textarea:
 * it is taken when the textarea arrives, not spent on the empty ref. Nor is it spent on a phone's
 * textarea while its bar is hidden. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: { ...actual.api, listWorkItemAttachments: vi.fn().mockResolvedValue({ attachments: [] }), listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }) },
  }
})

const detail = {
  workItem: { id: "TSK-12", status: "blocked", version: 1, title: "Item", createdBy: "operator" } as WorkItemFullWire,
  spendUsd: 0,
  events: [],
  comments: { comments: [], total: 0 },
} as unknown as WorkItemDetailWire

function thread(comment: boolean, phone: { barHidden?: boolean } | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TodoCapabilitiesProvider value={{ ...OPERATOR_CAPABILITIES, comment }}>
          <CommentsSection detail={detail} byName={new Map()} mobile={phone !== null} barHidden={phone?.barHidden} announce={() => {}} />
        </TodoCapabilitiesProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => clearComposerFocusRequests())

describe("a composer focus request for a reader who cannot comment yet", () => {
  it("waits for the composer and focuses it when it appears", async () => {
    const view = render(thread(false))
    expect(screen.queryByTestId("composer-input")).toBeNull()
    act(() => requestComposerFocus("TSK-12"))

    view.rerender(thread(true))
    const composer = await screen.findByTestId("composer-input")
    await waitFor(() => expect(document.activeElement).toBe(composer))
  })
})

describe("a composer focus request while the phone's bar is hidden", () => {
  it("waits for the bar to return", async () => {
    const view = render(thread(true, { barHidden: true }))
    const composer = await screen.findByTestId("composer-input")
    act(() => requestComposerFocus("TSK-12"))
    // jsdom lets a hidden field take focus, which a browser does not: the request must not be spent at all.
    expect(document.activeElement).not.toBe(composer)

    view.rerender(thread(true, { barHidden: false }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("composer-input")))
  })
})
