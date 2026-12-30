import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { askConfirm } from "@/lib/ask"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { answerAsk } from "@/test/ask"
import MemberRoot from "../member-root"

/* A board member's app is its own tree, not the operator's providers under a different guard, so the
 * confirmation that every cascade close asks, and the host of every other question, have to be mounted there too. */

vi.mock("@/routes/settings-provider", () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DocumentTitle: () => null,
}))
vi.mock("@/hooks/use-gateway", () => ({
  GatewayProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useGateway: () => ({ subscribe: () => () => {}, connectionSeq: 0 }),
}))
vi.mock("@/routes/client-providers", () => ({
  QueryInvalidationBridge: () => null,
  PhoneNoticesBridge: () => null,
  TodoMentionPrefixes: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock("@/components/ui/notices", () => ({ Notices: () => null }))
vi.mock("../member-routes", () => ({ MemberRoutes: () => <div data-testid="member-routes" /> }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getWorkItemTree: vi.fn().mockRejectedValue(new Error("no tree")) } }
})

describe("MemberRoot", () => {
  it("mounts the host of the dashboard's own questions", async () => {
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MemberRoot /></MemoryRouter></QueryClientProvider>)
    let answer!: Promise<boolean>
    act(() => { answer = askConfirm({ title: "Go on?", action: "Yes" }) })
    await answerAsk("Yes")
    await expect(answer).resolves.toBe(true)
  })

  it("mounts the cascade-close confirmation", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter><MemberRoot /></MemoryRouter></QueryClientProvider>)
    await screen.findByTestId("member-routes")

    let answer!: Promise<boolean>
    act(() => { answer = confirmCascadeClose("TSK-1") })
    expect(await screen.findByTestId("cascade-close-dialog")).toBeTruthy()

    act(() => { screen.getByTestId("cascade-close-cancel").click() })
    await expect(answer).resolves.toBe(false)
  })
})
