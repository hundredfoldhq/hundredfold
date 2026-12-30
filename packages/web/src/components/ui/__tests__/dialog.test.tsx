import "@/test/preload-dialogs"
import * as React from "react"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../dialog"

function Example({ onOpenChange, ...content }: { onOpenChange?: (open: boolean) => void } & Partial<React.ComponentProps<typeof DialogContent>>) {
  return (
    <Dialog onOpenChange={onOpenChange}>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent data-testid="box" {...content}>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>About it</DialogDescription>
        <input aria-label="First field" />
        <DialogClose asChild>
          <button type="button">Done</button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}

describe("Dialog", () => {
  it("is a modal named by its title and described by its description, and its trigger says so", async () => {
    render(<Example />)
    const trigger = screen.getByRole("button", { name: "Open" })
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog")
    expect(trigger.getAttribute("aria-expanded")).toBe("false")

    await userEvent.click(trigger)

    const dialog = await screen.findByRole("dialog", { name: "Title" })
    expect(dialog.getAttribute("aria-describedby")).toBe(screen.getByText("About it").id)
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    expect(trigger.getAttribute("aria-controls")).toBe(dialog.id)
  })

  it("moves focus to its first control and gives it back to the trigger on close", async () => {
    render(<Example />)
    const trigger = screen.getByRole("button", { name: "Open" })
    trigger.focus()
    await userEvent.click(trigger)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("First field")))

    await userEvent.click(screen.getByRole("button", { name: "Done" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it("leaves focus on the dialog when onOpenAutoFocus prevents it", async () => {
    render(<Example onOpenAutoFocus={(event) => event.preventDefault()} />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    const dialog = await screen.findByRole("dialog")
    await waitFor(() => expect(document.activeElement).toBe(dialog))
  })

  it("closes on Escape, unless onEscapeKeyDown prevents it", async () => {
    const onEscapeKeyDown = vi.fn((event: KeyboardEvent) => event.preventDefault())
    render(<Example onEscapeKeyDown={onEscapeKeyDown} />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    await screen.findByRole("dialog")

    fireEvent.keyDown(document, { key: "Escape" })
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog")).not.toBeNull()

    onEscapeKeyDown.mockImplementation(() => {})
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("closes on a press on the scrim, but not for an alert dialog", async () => {
    const onOpenChange = vi.fn()
    const { unmount } = render(<Example onOpenChange={onOpenChange} role="alertdialog" dismissable={false} />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    const alert = await screen.findByRole("alertdialog")
    expect(alert).toBeTruthy()
    await userEvent.click(document.querySelector("[data-slot=dialog-overlay]")!)
    expect(screen.queryByRole("alertdialog")).not.toBeNull()
    unmount()

    render(<Example />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    await screen.findByRole("dialog")
    await userEvent.click(document.querySelector("[data-slot=dialog-overlay]")!)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("answers the Escape of the innermost of two dialogs only", async () => {
    render(
      <Dialog defaultOpen>
        <DialogContent data-testid="outer" showCloseButton={false}>
          <DialogTitle>Outer</DialogTitle>
          <Dialog>
            <DialogTrigger>Open inner</DialogTrigger>
            <DialogContent data-testid="inner" showCloseButton={false}>
              <DialogTitle>Inner</DialogTitle>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>,
    )
    await userEvent.click(await screen.findByRole("button", { name: "Open inner" }))
    await screen.findByTestId("inner")

    fireEvent.keyDown(document, { key: "Escape" })

    await waitFor(() => expect(screen.queryByTestId("inner")).toBeNull())
    expect(screen.queryByTestId("outer")).not.toBeNull()
  })

  it("hides the corner close button on request", async () => {
    render(<Example showCloseButton={false} />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    await screen.findByRole("dialog")
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull()
  })

  it("keeps what is inside when a key handler is added to an open dialog", async () => {
    const { rerender } = render(<Example />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    const field = (await screen.findByLabelText("First field")) as HTMLInputElement
    await userEvent.type(field, "kept")

    rerender(<Example onKeyDown={() => {}} />)

    expect(screen.getByLabelText("First field")).toBe(field)
    expect(field.value).toBe("kept")
  })
})

describe("Dialog placements", () => {
  async function open(content: Partial<React.ComponentProps<typeof DialogContent>> = {}) {
    render(<Example {...content} />)
    await userEvent.click(screen.getByRole("button", { name: "Open" }))
    const box = await screen.findByRole("dialog", { name: "Title" })
    // The mover is the box's parent and carries its enter/exit motion (`dialog-popup.tsx`).
    return { box, mover: box.parentElement! }
  }

  it("centres the box and pops it in by default", async () => {
    const { box, mover } = await open()
    expect(box.getAttribute("data-placement")).toBe("center")
    expect(box.className).toContain("-translate-y-1/2")
    expect(mover.className).toContain("animate-pop-in")
    expect(document.querySelector("[data-slot=dialog-grabber]")).toBeNull()
  })

  it("docks a bottom sheet to the bottom edge, full width, above the home indicator, and slides it up", async () => {
    const { box, mover } = await open({ placement: "sheet-bottom" })
    expect(box.getAttribute("data-placement")).toBe("sheet-bottom")
    expect(box.className).toMatch(/\binset-x-0\b/)
    expect(box.className).toMatch(/\bbottom-0\b/)
    expect(box.className).not.toContain("-translate-y-1/2")
    expect(box.className).toContain("safe-area-inset-bottom")
    expect(mover.className).toContain("animate-sheet-in")
    expect(mover.className).toContain("animate-sheet-out")
    // The handle is drawn, and is not read out.
    expect(box.querySelector("[data-slot=dialog-grabber]")?.getAttribute("aria-hidden")).toBe("true")
  })

  it("docks a side sheet to the end edge at full height and slides it in from the side", async () => {
    const { box, mover } = await open({ placement: "sheet-side" })
    expect(box.getAttribute("data-placement")).toBe("sheet-side")
    expect(box.className).toMatch(/\binset-y-0\b/)
    expect(box.className).toMatch(/\bright-0\b/)
    expect(box.className).not.toContain("-translate-x-1/2")
    expect(mover.className).toContain("animate-side-in")
    expect(mover.className).toContain("animate-side-out")
    expect(box.querySelector("[data-slot=dialog-grabber]")).toBeNull()
  })

  it("lets a caller's motion override the placement's", async () => {
    const { box, mover } = await open({ placement: "sheet-bottom", motion: "pop" })
    expect(box.getAttribute("data-placement")).toBe("sheet-bottom")
    expect(mover.className).toContain("animate-pop-in")
    expect(mover.className).not.toContain("animate-sheet-in")
  })

  it("is still a modal: a sheet closes on Escape and gives focus back", async () => {
    await open({ placement: "sheet-side" })
    const trigger = screen.getByRole("button", { name: "Open", hidden: true })
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})

describe("Dialog onExited", () => {
  function Controlled({ onExited }: { onExited: () => void }) {
    const [open, setOpen] = React.useState(true)
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-label="Sheet" onExited={onExited}>
          <p>Inside</p>
        </DialogContent>
      </Dialog>
    )
  }

  it("reports once the closed box has left the page, and not while it is open", async () => {
    const onExited = vi.fn()
    render(<Controlled onExited={onExited} />)
    await screen.findByRole("dialog", { name: "Sheet" })
    expect(onExited).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(onExited).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("a held Enter or Space", () => {
  const onClick = vi.fn()
  const onKeyDown = vi.fn()

  async function openQuestion() {
    render(
      <Dialog defaultOpen>
        <DialogContent onKeyDown={onKeyDown}>
          <DialogTitle>Title</DialogTitle>
          <textarea aria-label="Notes" />
          <input aria-label="Name" />
          <input aria-label="Tick" type="checkbox" />
          <button type="button" autoFocus onClick={onClick}>Delete</button>
        </DialogContent>
      </Dialog>,
    )
    const button = await screen.findByRole("button", { name: "Delete" })
    await waitFor(() => expect(document.activeElement).toBe(button))
    onKeyDown.mockClear()
    return button
  }

  /** Whether the key is left to do what it does: `fireEvent` answers false once something has prevented it. */
  const press = (target: Element, key: string, repeat: boolean) => fireEvent.keyDown(target, { key, repeat })

  it.each(["Enter", " "])("does nothing with its repeats on the focused action (%j), and a fresh press is heard", async (key) => {
    const button = await openQuestion()

    expect(press(button, key, true)).toBe(false)
    expect(onKeyDown).not.toHaveBeenCalled()

    expect(press(button, key, false)).toBe(true)
    expect(onKeyDown).toHaveBeenCalledTimes(1)
  })

  it("goes on writing where it is typed, but neither sends a field nor ticks a box", async () => {
    await openQuestion()

    expect(press(screen.getByLabelText("Notes"), "Enter", true)).toBe(true)
    expect(press(screen.getByLabelText("Notes"), " ", true)).toBe(true)
    expect(press(screen.getByLabelText("Name"), " ", true)).toBe(true)
    expect(press(screen.getByLabelText("Name"), "Enter", true)).toBe(false)
    expect(press(screen.getByLabelText("Tick"), " ", true)).toBe(false)
  })

  it("leaves other held keys alone", async () => {
    const button = await openQuestion()
    expect(press(button, "ArrowDown", true)).toBe(true)
  })
})
