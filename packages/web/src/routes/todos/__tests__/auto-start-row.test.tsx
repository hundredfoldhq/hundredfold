import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import { AutoStartRow } from "../task-page/auto-start-row"

/* US5: the per-Todo auto-start switch writes `{ autoStart }` and
 * nothing else, and reads "on" when the Todo has no dispatch config. */

const authFetch = vi.fn()
vi.mock("@/lib/auth", () => ({ authFetch: (...args: unknown[]) => authFetch(...args) }))

function detail(over: Partial<WorkItemDetailWire> & { dispatchConfig?: unknown } = {}): WorkItemDetailWire {
  return {
    workItem: { id: "TSK-7", title: "Spare-window work", status: "backlog" } as WorkItemDetailWire["workItem"],
    spendUsd: 0,
    events: [],
    ...over,
  } as WorkItemDetailWire
}

function renderRow(d: WorkItemDetailWire) {
  const qc = new QueryClient()
  render(<QueryClientProvider client={qc}><AutoStartRow detail={d} /></QueryClientProvider>)
  return screen.getByRole("switch", { name: "Auto-dispatch this Todo" })
}

beforeEach(() => {
  authFetch.mockReset()
  authFetch.mockResolvedValue({ ok: true, json: async () => ({ dispatchConfig: { autoStart: false } }) })
})

describe("AutoStartRow", () => {
  it("reads on when the Todo has no dispatch config", () => {
    expect((renderRow(detail()) as HTMLInputElement).checked).toBe(true)
  })

  it("reads off when the dispatch config says so", () => {
    expect((renderRow(detail({ dispatchConfig: { autoStart: false, engine: "opencode" } })) as HTMLInputElement).checked).toBe(false)
  })

  it("writes exactly { autoStart: false } to the dispatch-config route, leaving the engine pin alone", async () => {
    fireEvent.click(renderRow(detail({ dispatchConfig: { autoStart: true, engine: "opencode", model: null, skills: [] } })))
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1))
    const [url, init] = authFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/work-items/TSK-7/dispatch-config")
    expect(init.method).toBe("PUT")
    expect(JSON.parse(init.body as string)).toEqual({ autoStart: false })
  })

  it("surfaces a refused write instead of pretending it landed", async () => {
    authFetch.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "requires the operator" }) })
    fireEvent.click(renderRow(detail()))
    await screen.findByText("requires the operator")
  })

  it("flips the switch at once, before the write has answered", async () => {
    authFetch.mockReturnValue(new Promise(() => {})) // a write that never settles
    const sw = renderRow(detail()) as HTMLInputElement
    fireEvent.click(sw)
    expect(sw.checked).toBe(false)
    expect(sw.disabled).toBe(false)
    expect(screen.getByText("The board walk never starts this Todo")).toBeTruthy()
  })

  it("sends quick flicks one after another and ends on the last choice", async () => {
    const gates: Array<() => void> = []
    authFetch.mockImplementation(
      () => new Promise((resolve) => gates.push(() => resolve({ ok: true, json: async () => ({ dispatchConfig: { autoStart: true } }) }))),
    )
    const sw = renderRow(detail()) as HTMLInputElement
    fireEvent.click(sw) // off
    fireEvent.click(sw) // on again
    expect(sw.checked).toBe(true)
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1))
    gates[0]()
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2))
    expect(authFetch.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string))).toEqual([{ autoStart: false }, { autoStart: true }])
    expect(sw.checked).toBe(true)
  })

  it("rolls the switch back when the write is refused", async () => {
    authFetch.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: "requires the operator" }) })
    const sw = renderRow(detail()) as HTMLInputElement
    fireEvent.click(sw)
    expect(sw.checked).toBe(false)
    await screen.findByText("requires the operator")
    await waitFor(() => expect(sw.checked).toBe(true))
  })
})
