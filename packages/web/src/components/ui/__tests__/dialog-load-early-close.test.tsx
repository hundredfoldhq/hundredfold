import { act, render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { Dialog, DialogContent } from "../dialog"

/* A dialog closed while its React Aria half is still being fetched. The chunk never arrives here. */

vi.mock("../dialog-popup", async () => {
  await new Promise(() => {})
  return {}
})

describe("a dialog closed before its popup has loaded", () => {
  it("reports its exit at once, since there is no box to wait for", async () => {
    const onExited = vi.fn()
    let rendered!: ReturnType<typeof render>
    await act(async () => {
      rendered = render(
        <Dialog open>
          <DialogContent aria-label="Early" onExited={onExited} />
        </Dialog>,
      )
    })
    expect(onExited).not.toHaveBeenCalled()
    await act(async () => {
      rendered.rerender(
        <Dialog open={false}>
          <DialogContent aria-label="Early" onExited={onExited} />
        </Dialog>,
      )
    })
    expect(onExited).toHaveBeenCalledTimes(1)
  })
})
