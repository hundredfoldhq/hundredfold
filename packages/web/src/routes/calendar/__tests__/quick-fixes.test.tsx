import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { QuickFixes } from "../detail/quick-fixes"

const calls = vi.hoisted(() => ({ getDeadlineFixes: vi.fn(), applyDeadlineFix: vi.fn() }))
vi.mock("@/lib/calendar-api", () => calls)

const list = (fixes: object[]) => ({ todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 60, fixes, version: 1 })

it("says why a fix was refused, and reads the fixes again", async () => {
  calls.getDeadlineFixes
    .mockResolvedValueOnce(list([{ kind: "free_block", busyId: "busy_1", title: "Lunch", state: "on_track", shortfallMin: 0 }]))
    .mockResolvedValue(list([]))
  calls.applyDeadlineFix.mockRejectedValue(new ApiError(409, "That busy time now repeats, so it was left alone", "calendar_fix_not_offered"))
  render(<QueryClientProvider client={new QueryClient()}><QuickFixes todoId="TSK-1" /></QueryClientProvider>)

  fireEvent.click(await screen.findByRole("button", { name: /Free “Lunch”/ }))

  expect((await screen.findByRole("status")).textContent).toBe("That busy time now repeats, so it was left alone")
  await waitFor(() => expect(screen.queryByRole("button", { name: /Free “Lunch”/ })).toBeNull())
})
