import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { confirmCascadeClose } from "@/lib/cascade-close-confirm"
import { CascadeCloseHost } from "../cascade-close-host"

/* The real dialog fades out after it is answered, and for that moment the question is already gone. jsdom has no
 * exit animation, so the dialog here is a stand-in that holds its content once rendered, which is the frame the
 * title has to survive. */

vi.mock("@/components/ui/dialog", async () => {
  const React = await import("react")
  return {
    Dialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    DialogContent: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
    DialogTitle: ({ children }: { children: React.ReactNode }) => <h2 data-testid="title">{children}</h2>,
    DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getWorkItemTree: vi.fn().mockResolvedValue({ tree: { root: { id: "TSK-1", status: "executing", children: [] }, totals: {}, spendUsd: 0 } }) } }
})

describe("the cascade-close confirmation on its way out", () => {
  it("keeps naming the Todo once it is answered, never reading \"Close ?\"", async () => {
    render(<QueryClientProvider client={new QueryClient()}><CascadeCloseHost /></QueryClientProvider>)
    act(() => { void confirmCascadeClose("TSK-1") })
    await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("Close TSK-1?"))

    fireEvent.click(screen.getByTestId("cascade-close-cancel"))

    // The question is gone; the dialog is still on screen, fading.
    expect(screen.getByTestId("title").textContent).toBe("Close TSK-1?")
  })
})
