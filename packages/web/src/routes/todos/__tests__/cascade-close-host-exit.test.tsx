import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { api } from "@/lib/api"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { CascadeCloseHost } from "../cascade-close-host"

/* The real dialog fades out after it is answered, and for that moment the question is already gone. jsdom has no
 * exit animation, so the dialog here is a stand-in that holds its content once rendered, which is the frame the
 * title has to survive. */

vi.mock("@/components/ui/dialog", async () => {
  return {
    Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
    DialogContent: ({ children }: { children: ReactNode }) => <section>{children}</section>,
    DialogTitle: ({ children }: { children: ReactNode }) => <h2 data-testid="title">{children}</h2>,
    DialogDescription: ({ children, ...props }: { children: ReactNode }) => <p {...props}>{children}</p>,
  }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getWorkItemTree: vi.fn() } }
})

type Tree = Awaited<ReturnType<typeof api.getWorkItemTree>>
const treeOf = (id: string) => ({ tree: { root: { id, status: "executing", children: [] }, totals: {}, spendUsd: 0 } }) as unknown as Tree
const counts = () => vi.mocked(api.getWorkItemTree).mockImplementation((id) => Promise.resolve(treeOf(id)))
const stillCounting = () => vi.mocked(api.getWorkItemTree).mockImplementation(() => new Promise<Tree>(() => {}))

const title = () => screen.getByTestId("title").textContent
const message = () => screen.getByTestId("cascade-close-message").textContent
const confirmButton = () => screen.getByTestId<HTMLButtonElement>("cascade-close-confirm")

async function ask(id: string) {
  act(() => { void confirmCascadeClose(id) })
  await waitFor(() => expect(title()).toBe(`Close ${id}?`))
}
const counted = () => waitFor(() => expect(confirmButton().disabled).toBe(false))
const cancel = () => fireEvent.click(screen.getByTestId("cascade-close-cancel"))
const mount = () => render(<QueryClientProvider client={new QueryClient()}><CascadeCloseHost /></QueryClientProvider>)

/* The question is gone once it is answered; the dialog is still on screen, fading. */
describe("the cascade-close confirmation on its way out", () => {
  afterEach(() => vi.mocked(api.getWorkItemTree).mockReset())

  it("keeps naming the Todo once it is answered, never reading \"Close ?\"", async () => {
    counts()
    mount()
    await ask("TSK-1")
    await counted()
    const asked = message()

    cancel()

    expect(title()).toBe("Close TSK-1?")
    expect(message()).toBe(asked)
  })

  it("keeps naming it when it is answered before its sub-Todos are counted", async () => {
    stillCounting()
    mount()
    await ask("TSK-1")

    cancel()

    expect(title()).toBe("Close TSK-1?")
    expect(message()).toBe("Counting its open sub-Todos…")
  })

  it("never names the Todo asked about before", async () => {
    counts()
    mount()
    await ask("TSK-1")
    await counted()
    cancel()

    stillCounting()
    await ask("TSK-2")
    cancel()

    expect(title()).toBe("Close TSK-2?")
    expect(message()).toBe("Counting its open sub-Todos…")
  })
})
