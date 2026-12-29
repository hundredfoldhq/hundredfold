import "@/test/preload-dialogs"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { AskHost } from "@/components/ask-host"
import { askConfirm, askText, showText } from "@/lib/ask"
import { answerAsk, findAsk } from "@/test/ask"

/** Asks inside `act`, so the host has the question before the test looks for it. */
function asked<T>(ask: () => Promise<T>): Promise<T> {
  let answer!: Promise<T>
  act(() => { answer = ask() })
  return answer
}

const remove = () => askConfirm({ title: "Delete this session?", action: "Delete", destructive: true })
const rename = () => askText({ title: "Rename chat", value: "Old name", action: "Rename" })

describe("the dashboard's own questions", () => {
  it.each([["Delete", true], ["Cancel", false]])("answers %s as %s", async (button, expected) => {
    render(<AskHost />)
    const answer = asked(remove)
    expect(within(await findAsk()).getByText("Delete this session?")).toBeTruthy()
    await answerAsk(button)
    await expect(answer).resolves.toBe(expected)
  })

  it("takes Escape as no", async () => {
    render(<AskHost />)
    const answer = asked(remove)
    await findAsk()
    fireEvent.keyDown(document, { key: "Escape" })
    await expect(answer).resolves.toBe(false)
  })

  it("answers the question it replaces with no", async () => {
    render(<AskHost />)
    const first = asked(remove)
    await findAsk()
    const second = asked(rename)
    await expect(first).resolves.toBe(false)
    expect((await screen.findByRole<HTMLInputElement>("textbox")).value).toBe("Old name")
    await answerAsk("Cancel")
    await expect(second).resolves.toBeNull()
  })

  it("returns the text the field was left with, starting from the current value", async () => {
    render(<AskHost />)
    const answer = asked(rename)
    const field = within(await findAsk()).getByRole<HTMLInputElement>("textbox")
    expect(field.value).toBe("Old name")
    expect(document.activeElement).toBe(field)
    await answerAsk("Rename", "New name")
    await expect(answer).resolves.toBe("New name")
  })

  it("will not submit a blank field", async () => {
    render(<AskHost />)
    void asked(rename)
    const dialog = await findAsk()
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "   " } })
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Rename" }).disabled).toBe(true)
  })

  it("shows text to copy, read-only, with one button to close it", async () => {
    render(<AskHost />)
    const done = asked(() => showText({ title: "Copy this log", value: "line one\nline two" }))
    const dialog = await findAsk()
    const field = within(dialog).getByRole<HTMLTextAreaElement>("textbox")
    expect(field.readOnly).toBe(true)
    expect(field.value).toBe("line one\nline two")
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull()
    await answerAsk("Done")
    await expect(done).resolves.toBeUndefined()
  })

  it("answers no when its host goes away with the question open", async () => {
    const host = render(<AskHost />)
    const answer = asked(remove)
    await findAsk()
    host.unmount()
    await expect(answer).resolves.toBe(false)
  })
})
