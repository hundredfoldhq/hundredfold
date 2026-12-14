import type { ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, type RenderResult } from "@testing-library/react"
import type { DecisionWire } from "@/lib/decision-wire"
import { queryKeys } from "@/lib/query-keys"

/** A decision as the gateway sends it, open and answerable; each test says only what it changes. */
export function decision(over: Partial<DecisionWire> = {}): DecisionWire {
  return {
    id: "dec_0123456789ab",
    target: { kind: "chat", sessionId: "sess-1" },
    asker: { sessionId: "sess-1", employee: "scout" },
    question: "How should the export roll out?",
    options: [
      { n: 1, label: "Every tenant tonight", detail: "One release." },
      { n: 2, label: "Affected tenants first", detail: "Widen after one clean night." },
      { n: 3, label: "Wait for the regression test" },
    ],
    recommended: 2,
    allowOther: true,
    context: "The fix passes on staging.",
    state: "open",
    createdAt: "2026-12-14T12:04:00.000Z",
    viewer: { canAnswer: true },
    ...over,
  }
}

export function answered(over: Partial<DecisionWire> = {}): DecisionWire {
  return decision({
    state: "answered",
    answer: { option: 2, label: "Affected tenants first", text: null, by: "operator", surface: "chat", at: "2026-12-14T12:08:00.000Z" },
    ...over,
  })
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

/** The asker's display name is read from the org; seeding it keeps a card from asking the gateway. */
export function renderWithClient(ui: ReactElement): RenderResult & { client: QueryClient; rerenderWith: (next: ReactElement) => void } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(queryKeys.org.all, { departments: [], employees: [{ name: "scout", displayName: "Scout" }], hierarchy: {} })
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
  return { ...view, client, rerenderWith: (next: ReactElement) => view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>) }
}
