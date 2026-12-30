import { useSyncExternalStore } from "react"

/* The dashboard's own yes/no and text questions, in place of `window.confirm` and `window.prompt`: the web view
 * of the Apple shells implements none of the browser's dialog callbacks, so there those show nothing and answer
 * no (`alert` shows nothing either; use `raiseNotice`). One question at a time, drawn by `AskHost`, which is
 * mounted once per app. Unlike the browser's, these do not stop the page while they wait, so what that stop did
 * is done by hand: the command dispatcher holds the app's shortcuts, and a change of address answers no. So does
 * a press or a key before the box has been drawn, or it would open under someone typing and take a space as yes. */

/** A text field under the title. `readOnly` shows text for the person to copy by hand. */
export interface AskField {
  value: string
  readOnly?: boolean
}

export interface AskOptions {
  title: string
  /** What the button that says yes is called. */
  action: string
  destructive?: boolean
}

export interface AskRequest extends AskOptions {
  /** Tells one question from the next, so a replaced one does not keep its field's text. */
  id: number
  field?: AskField
  /** `value` is what the field held when the answer was yes. */
  settle: (confirmed: boolean, value?: string) => void
}

let pending: AskRequest | null = null
/** The last question whose box reached the page. */
let drawnId = 0
let nextId = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

/** Answers the open question no, for when what it was asked about may no longer be on screen. */
export function cancelAsk(): void {
  pending?.settle(false)
}

/** Called by the box once it is on the page. */
export function markAskDrawn(id: number): void {
  drawnId = id
}

/** Answers the open question no if its box is not on the page yet (its code is still loading). */
export function cancelUndrawnAsk(): void {
  if (pending && pending.id !== drawnId) cancelAsk()
}

/** Resolves the field's text (empty with no field) on yes, and `null` on Cancel, Escape or a newer question. */
function ask(options: AskOptions & { field?: AskField }): Promise<string | null> {
  cancelAsk()
  return new Promise((resolve) => {
    const request: AskRequest = {
      ...options,
      id: (nextId += 1),
      settle: (confirmed, value = "") => {
        if (pending === request) {
          pending = null
          emit()
        }
        resolve(confirmed ? value : null)
      },
    }
    pending = request
    emit()
  })
}

export async function askConfirm(options: AskOptions): Promise<boolean> {
  return (await ask(options)) !== null
}

export function askText({ value, ...options }: AskOptions & { value: string }): Promise<string | null> {
  return ask({ ...options, field: { value } })
}

/** Puts text in front of the person to copy, for when nothing can copy it for them. */
export async function showText({ title, value }: { title: string; value: string }): Promise<void> {
  await ask({ title, action: "Done", field: { value, readOnly: true } })
}

export function usePendingAsk(): AskRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pending,
    () => null,
  )
}
