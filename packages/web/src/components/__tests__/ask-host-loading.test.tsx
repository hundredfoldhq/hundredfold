import { act, fireEvent, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { askConfirm } from "@/lib/ask"
import { answerAsk, findAsk, renderAskHost } from "@/test/ask"

/* A question asked before the box's code has loaded shows nothing to answer. The box must not open later, with its
 * yes focused, under someone who has gone on to type. */

const code = vi.hoisted(() => {
  let land!: () => void
  return { landed: new Promise<void>((resolve) => { land = resolve }), land: () => land() }
})
vi.mock("@/components/ui/dialog-popup", async (importOriginal) => {
  await code.landed
  return importOriginal()
})

function remove() {
  let answer!: Promise<boolean>
  act(() => { answer = askConfirm({ title: "Delete this session?", action: "Delete", destructive: true }) })
  return answer
}

// One test, in order: the code can only land once per file.
it("is withdrawn by a key or a press until its box is drawn, and by neither after", async () => {
  renderAskHost()

  const typedOver = remove()
  fireEvent.keyDown(document.body, { key: "p" })
  await expect(typedOver).resolves.toBe(false)

  const pressedOver = remove()
  fireEvent.pointerDown(document.body)
  await expect(pressedOver).resolves.toBe(false)

  const answer = remove()
  fireEvent.keyDown(document.body, { key: "Backspace", repeat: true })
  await act(async () => { code.land(); await code.landed })
  const dialog = await findAsk()
  expect(screen.getAllByTestId("ask-dialog")).toHaveLength(1)
  fireEvent.keyDown(dialog, { key: "p" })
  fireEvent.pointerDown(dialog)
  await answerAsk("Delete")
  await expect(answer).resolves.toBe(true)
})
