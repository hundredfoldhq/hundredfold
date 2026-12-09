import { expect } from "vitest"
import { fireEvent, screen, waitFor } from "@testing-library/react"

/** Answer the cascade-close confirmation (`CascadeCloseHost`): wait for it to be
 *  counted, then press Confirm or Cancel. */
export async function answerCascadeClose(answer: "confirm" | "cancel") {
  const button = (await screen.findByTestId(`cascade-close-${answer}`)) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
}
