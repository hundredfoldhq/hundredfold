import { act, render, renderHook, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Notices } from "@/components/ui/notices"
import { noticeTitles } from "@/test/notices"
import { useMoveNotice } from "../board/use-move-notice"

afterEach(() => vi.useRealTimers())

describe("a move's notice", () => {
  // A drag says nothing of its own, so nothing else would take the earlier Undo's place.
  it("is taken back when the same Todo moves again, and no other Todo's is", () => {
    vi.useFakeTimers()
    render(<Notices />)
    const { result } = renderHook(() => useMoveNotice())
    act(() => {
      result.current.sayMoved("TSK-1", "TSK-1 moved to Done", vi.fn())
      result.current.sayMoved("TSK-2", "TSK-2 moved to Done", vi.fn())
      vi.advanceTimersByTime(0)
    })

    act(() => result.current.retractUndo("TSK-1"))

    expect(noticeTitles()).toEqual(["TSK-2 moved to Done"])
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1)
  })
})
