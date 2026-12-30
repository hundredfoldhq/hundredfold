import * as React from "react"
import { Dialog as AriaDialog } from "react-aria-components/Dialog"
import { Modal, ModalOverlay } from "react-aria-components/Modal"
import { useObjectRef } from "react-aria/useObjectRef"

import { ignoreHeldKey } from "@/lib/held-key"
import { cn } from "@/lib/utils"

/**
 * Everything of the dialogs that is React Aria, and the one modal the app's dialogs, sheets and lightbox are
 * drawn in. `dialog.tsx` loads it the first time a dialog opens (a dialog sits in the always-loaded shell, where
 * the modal's focus containment, scroll lock and overlay stack would add to the initial path); a module that is
 * itself in a lazy chunk (the Todo dialogs and sheets) imports it directly.
 *
 * What React Aria's modal does that the Radix dialog did, and more: focus moves in on open and is contained, then
 * returns on close; Escape and a press on the scrim close it; the page behind is hidden from assistive tech and
 * cannot scroll (iOS included). Unlike Radix it stacks: a popover, menu or select opened inside it, or a second
 * modal opened over it, sits above it and gets the keyboard and the press first, with no portal to route.
 *
 * A held Enter or Space does nothing inside it (`ignoreHeldKey`): a dialog takes focus from the press that opened
 * it, and that key's repeats would answer its question before anyone had read it.
 *
 * Three elements, because React Aria watches the first two for the exit animation and the box is the third:
 *   scrim   `ModalOverlay`  fills the viewport (the visual one, so a phone keyboard does not push it off), fades.
 *   mover   `Modal`         fills the scrim, does not take presses, and carries the box's enter/exit motion.
 *   box     `Dialog`        the visible dialog, where `className` lands. It is `absolute` in the mover, so the
 *                           positioning classes a call site gave a Radix content (`inset-x-3 bottom-3`,
 *                           `top-1/2 left-1/2 -translate-*`) read the same.
 * The motion is on the mover rather than the box because React Aria asks only those two elements what they are
 * animating before it unmounts them, and only a box that is not itself animating can keep a `translate` centring it.
 */

/** How the box arrives and leaves; each pair is a keyframe in `globals.css`, whose durations collapse under reduced motion. */
const MOTION = {
  pop: "motion-safe:data-[entering]:animate-pop-in motion-safe:data-[exiting]:animate-pop-out",
  sheet: "motion-safe:data-[entering]:animate-sheet-in motion-safe:data-[exiting]:animate-sheet-out",
  "sheet-pop":
    "motion-safe:data-[entering]:animate-sheet-in motion-safe:data-[exiting]:animate-sheet-out sm:motion-safe:data-[entering]:animate-pop-in sm:motion-safe:data-[exiting]:animate-pop-out",
  side: "motion-safe:data-[entering]:animate-side-in motion-safe:data-[exiting]:animate-side-out",
} as const

export type DialogMotion = keyof typeof MOTION

/**
 * Where the box sits, and so how it arrives unless the caller says otherwise. A caller that positions its own box
 * (the Todo dialogs, the pickers) gives no placement and keeps its classes; `DialogContent` defaults to `center`.
 *   center        in the middle, at most `lg` wide.
 *   sheet-bottom  docked to the bottom edge at full width (at most `lg`, centred, from `sm` up), above the home
 *                 indicator, with a drawn handle; slides up. The phone's sheets. A long sheet scrolls an inner body
 *                 (`overflow-hidden` on the box, `min-h-0 overflow-y-auto` on the body), so the handle stays put.
 *   sheet-side    docked to the end edge at full height, at most 420px wide; slides in from the side.
 */
const PLACEMENT = {
  center: {
    motion: "pop",
    className:
      "absolute top-1/2 left-1/2 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-[var(--radius-xl)] p-6 sm:max-w-lg",
  },
  "sheet-bottom": {
    motion: "sheet",
    className:
      "absolute inset-x-0 bottom-0 flex max-h-[85dvh] min-w-0 flex-col gap-4 overflow-y-auto rounded-t-[var(--radius-xl)] px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:mx-auto sm:max-w-lg",
  },
  "sheet-side": {
    motion: "side",
    className:
      "absolute inset-y-0 right-0 flex w-[min(420px,calc(100%-2rem))] min-w-0 flex-col gap-4 overflow-y-auto rounded-l-[var(--radius-xl)] px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]",
  },
} as const satisfies Record<string, { motion: DialogMotion; className: string }>

export type DialogPlacement = keyof typeof PLACEMENT

const SCRIM_CLASS =
  "fixed inset-0 z-50 h-(--visual-viewport-height) bg-[var(--scrim)] motion-safe:data-[entering]:animate-overlay-in motion-safe:data-[exiting]:animate-overlay-out"

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export type DialogPopupProps = Omit<React.ComponentProps<"section">, "role"> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Whether a press on the scrim closes it. */
  dismissable?: boolean
  /** Where the box sits (see `PLACEMENT`); none for a caller that positions the box itself. */
  placement?: DialogPlacement
  /** How the box arrives; by default its placement's motion, or `pop`. */
  motion?: DialogMotion
  /** `alertdialog` for a confirmation that interrupts, which a screen reader announces with its description. */
  role?: "dialog" | "alertdialog"
  overlayClassName?: string
  /** Escape asked to close. Preventing the default keeps it open; leaving it closes. A popover or menu inside
   *  answers its own Escape first and this never sees it. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  /** Focus is about to move into the dialog. Preventing the default leaves it on the dialog itself, which
   *  React Aria has already focused; otherwise it goes to the first control, as the Radix dialog's did. */
  onOpenAutoFocus?: (event: Event) => void
}

/** The boxes that are open, innermost last: Escape belongs to the last. */
const openBoxes: HTMLElement[] = []

/** Escape closes unless the caller said otherwise. Heard on the document, as the Radix dialog heard it, because
 *  focus can be on the body (a press on a part of the box that takes none) and the key must still get out; only the
 *  innermost box answers. A popover or menu inside answers its own Escape first and stops it, so it never gets here. */
function useEscape(
  ref: React.RefObject<HTMLElement | null>,
  onEscapeKeyDown: DialogPopupProps["onEscapeKeyDown"],
  close: () => void,
) {
  const latest = React.useRef({ onEscapeKeyDown, close })
  latest.current = { onEscapeKeyDown, close }
  React.useEffect(() => {
    const node = ref.current
    if (!node) return
    openBoxes.push(node)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || openBoxes[openBoxes.length - 1] !== node) return
      latest.current.onEscapeKeyDown?.(event)
      if (event.defaultPrevented) return
      event.preventDefault()
      latest.current.close()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      openBoxes.splice(openBoxes.indexOf(node), 1)
    }
  }, [ref])
}

/** React Aria focuses the box on mount; the Radix dialog's content focused its first control, which is where a
 *  caller's own field or button expects to find the keyboard, unless it asked to leave it. */
function useOpenAutoFocus(ref: React.RefObject<HTMLElement | null>, onOpenAutoFocus: DialogPopupProps["onOpenAutoFocus"]) {
  const latest = React.useRef(onOpenAutoFocus)
  latest.current = onOpenAutoFocus
  React.useEffect(() => {
    const node = ref.current
    if (!node) return
    const event = new Event("dialog.openAutoFocus", { cancelable: true })
    latest.current?.(event)
    if (event.defaultPrevented) return
    // A control that took focus itself (autoFocus) has it already.
    if (document.activeElement && document.activeElement !== node && node.contains(document.activeElement)) return
    node.querySelector<HTMLElement>(TABBABLE)?.focus({ preventScroll: true })
  }, [ref])
}

function PopupBox({
  ref,
  className,
  children,
  onKeyDown,
  onEscapeKeyDown,
  onOpenAutoFocus,
  close,
  placement,
  ...props
}: Omit<DialogPopupProps, "open" | "onOpenChange" | "dismissable" | "motion" | "overlayClassName"> & { close: () => void }) {
  const box = useObjectRef(ref as React.Ref<HTMLElement>)
  useEscape(box, onEscapeKeyDown, close)
  useOpenAutoFocus(box, onOpenAutoFocus)
  return (
    <AriaDialog
      ref={box as React.RefObject<HTMLElement>}
      data-placement={placement}
      className={cn("pointer-events-auto outline-none", placement && PLACEMENT[placement].className, className)}
      {...props}
    >
      {placement === "sheet-bottom" && (
        <span data-slot="dialog-grabber" aria-hidden className="mx-auto h-[5px] w-9 shrink-0 rounded-full bg-[var(--fill-primary)]" />
      )}
      {/* React Aria's dialog passes on no key handler; one wrapper that takes no box of its own gives the box's
          content the `onKeyDown` a Radix content took. It is always there, so adding or dropping the handler on an
          open dialog does not remount what is inside. It also holds the held-key guard, which what is portalled out of
          the dialog (a picker, a menu) is under too. */}
      <div className="contents" onKeyDownCapture={ignoreHeldKey} onKeyDown={onKeyDown}>{children}</div>
    </AriaDialog>
  )
}

export default function DialogPopup({
  open,
  onOpenChange,
  dismissable = true,
  placement,
  motion = placement ? PLACEMENT[placement].motion : "pop",
  overlayClassName,
  onEscapeKeyDown,
  ...box
}: DialogPopupProps) {
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange])
  return (
    <ModalOverlay
      isOpen={open}
      onOpenChange={onOpenChange}
      isDismissable={dismissable}
      // Escape is the box's to answer (`useEscape`), so a caller can keep the dialog open on it.
      isKeyboardDismissDisabled
      data-slot="dialog-overlay"
      className={cn(SCRIM_CLASS, overlayClassName)}
    >
      <Modal className={cn("pointer-events-none absolute inset-0 outline-none", MOTION[motion])}>
        <PopupBox close={close} placement={placement} onEscapeKeyDown={onEscapeKeyDown} {...box} />
      </Modal>
    </ModalOverlay>
  )
}
