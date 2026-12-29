import { fireEvent, screen, within } from "@testing-library/react"
import { vi } from "vitest"

/** The browser's dialogs as the Apple shells' web view has them: nothing is shown, and the answer is no. */
export function stubBrowserDialogs() {
  vi.stubGlobal("confirm", vi.fn(() => false))
  vi.stubGlobal("prompt", vi.fn(() => null))
  vi.stubGlobal("alert", vi.fn())
}

/** The open question from `lib/ask.ts`. An `AskHost` must be mounted. */
export async function findAsk() {
  return screen.findByTestId("ask-dialog")
}

/** Presses one of the open question's buttons, typing into its field first when `text` is given. */
export async function answerAsk(button: string, text?: string) {
  const dialog = await findAsk()
  if (text !== undefined) fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: text } })
  fireEvent.click(within(dialog).getByRole("button", { name: button }))
}
