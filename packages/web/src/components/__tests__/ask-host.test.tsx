import "@/test/preload-dialogs"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { AskHost } from "@/components/ask-host"
import { askConfirm, askText, showText } from "@/lib/ask"
import { answerAsk, findAsk, renderAskHost } from "@/test/ask"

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
    renderAskHost()
    const answer = asked(remove)
    expect(within(await findAsk()).getByText("Delete this session?")).toBeTruthy()
    await answerAsk(button)
    await expect(answer).resolves.toBe(expected)
  })

  it("takes Escape as no", async () => {
    renderAskHost()
    const answer = asked(remove)
    await findAsk()
    fireEvent.keyDown(document, { key: "Escape" })
    await expect(answer).resolves.toBe(false)
  })

  it("keeps the question on an Escape that ends an input method's composition", async () => {
    renderAskHost()
    const answer = asked(rename)
    const field = within(await findAsk()).getByRole("textbox")
    fireEvent.keyDown(field, { key: "Escape", isComposing: true })
    await answerAsk("Rename", "New name")
    await expect(answer).resolves.toBe("New name")
  })

  it("answers the question it replaces with no", async () => {
    renderAskHost()
    const first = asked(remove)
    await findAsk()
    const second = asked(rename)
    await expect(first).resolves.toBe(false)
    expect((await screen.findByRole<HTMLInputElement>("textbox")).value).toBe("Old name")
    await answerAsk("Cancel")
    await expect(second).resolves.toBeNull()
  })

  it("returns the text the field was left with, starting from the current value", async () => {
    renderAskHost()
    const answer = asked(rename)
    const field = within(await findAsk()).getByRole<HTMLInputElement>("textbox")
    expect(field.value).toBe("Old name")
    expect(document.activeElement).toBe(field)
    await answerAsk("Rename", "New name")
    await expect(answer).resolves.toBe("New name")
  })

  it("will not submit a blank field", async () => {
    renderAskHost()
    void asked(rename)
    const dialog = await findAsk()
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "   " } })
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Rename" }).disabled).toBe(true)
  })

  it("shows text to copy, read-only, with one button to close it", async () => {
    renderAskHost()
    const done = asked(() => showText({ title: "Copy this log", value: "line one\nline two" }))
    const dialog = await findAsk()
    const field = within(dialog).getByRole<HTMLTextAreaElement>("textbox")
    expect(field.readOnly).toBe(true)
    expect(field.value).toBe("line one\nline two")
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull()
    await answerAsk("Done")
    await expect(done).resolves.toBeUndefined()
  })

  it.each(["/?session=b", "/skills"])("answers no when the address becomes %s", async (to) => {
    let navigate!: NavigateFunction
    function Probe() { navigate = useNavigate(); return null }
    render(<MemoryRouter initialEntries={["/?session=a"]}><AskHost /><Probe /></MemoryRouter>)
    const answer = asked(remove)
    await findAsk()
    act(() => { void navigate(to) })
    await expect(answer).resolves.toBe(false)
  })

  it("answers no when its host goes away with the question open", async () => {
    const host = renderAskHost()
    const answer = asked(remove)
    await findAsk()
    host.unmount()
    await expect(answer).resolves.toBe(false)
  })
})
