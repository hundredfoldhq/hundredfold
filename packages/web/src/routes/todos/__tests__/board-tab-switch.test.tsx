import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { DocView } from "@/components/chat/doc-view"
import type { WorkItemCompactWire } from "@/lib/api"
// DocView loads the board in its own chunk. Under a loaded host that first import takes about as long as the
// query wait below allows, and its cost is paid only by the first test; load it before the tests run instead.
import "../board/board-tab-view"
import { clearBoardScrollCache } from "../board/board-route"

/* Two board tabs shown in one place, as a pane shows its tabs: each is its own view and comes back where it was
 * left, two tabs of one board included. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: null, authState: { accountsEnabled: true, principal: null } }) }))

const CARD = {
  id: "PLT-1", version: 1, title: "Item", status: "backlog", assignee: null, department: "platform", source: "human", sourceRef: null,
  createdBy: "operator", parentId: null, rootId: "PLT-1", depth: 0, dueAt: null, labels: [], blocked: false,
  updatedAt: "2026-07-23T08:00:00.000Z", rank: null, project: null,
} as unknown as WorkItemCompactWire

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: async (params: { status?: string }) => {
        const items = params.status === "backlog" ? [CARD] : []
        return { workItems: items, total: items.length, totals: { backlog: items.length }, nextOffset: null }
      },
      listProjects: async () => ({ projects: [] }),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [{ slug: "platform", prefix: "PLT", createdAt: "", todoCount: 1 }] }),
      getOrg: async () => ({ departments: ["platform"], employees: [] }),
    },
  }
})

// jsdom lays nothing out, so an element keeps no scroll offset of its own.
const offsets = new WeakMap<Element, number>()
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) { return offsets.get(this) ?? 0 },
    set(this: Element, value: number) { offsets.set(this, value) },
  })
})
afterAll(() => { delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop })

beforeEach(() => {
  clearBoardScrollCache()
  localStorage.clear()
  sessionStorage.clear()
})

function pane() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (tabId: string) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DocView doc={{ kind: "board", tabId }} />
      </MemoryRouter>
    </QueryClientProvider>
  )
  let view: ReturnType<typeof render>
  return async (tabId: string) => {
    if (view) view.rerender(tree(tabId))
    else view = render(tree(tabId))
    await screen.findByTestId("board-card-PLT-1")
    return screen.getByTestId("todo-board-scroll")
  }
}

const scrollTo = (scroller: HTMLElement, top: number) => act(() => { scroller.scrollTop = top; fireEvent.scroll(scroller) })

describe("switching between board tabs", () => {
  it.each([
    ["two boards", "board:platform", "board:everything"],
    ["one board with two filters", "board:everything", "board:everything?department=platform"],
  ])("brings each back where it was left: %s", async (_name, first, second) => {
    const show = pane()
    scrollTo(await show(first), 150)
    const other = await show(second)
    expect(other.scrollTop).toBe(0)
    scrollTo(other, 300)
    expect((await show(first)).scrollTop).toBe(150)
    expect((await show(second)).scrollTop).toBe(300)
  })
})
