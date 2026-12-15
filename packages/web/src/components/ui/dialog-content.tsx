import * as React from "react"
import { XIcon } from "@/components/ui/icon"

import { cn } from "@/lib/utils"
import type { DialogPopupProps } from "./dialog-popup"
import { loadedPopup, retryFailedLoad } from "./dialog-load"
import { DialogClose, useDialogRoot, type DialogRoot } from "./dialog-root"
import { DialogLoadBoundary, DialogLoadingScrim } from "./dialog-loading"

/* The dialog's box, drawn by the popup once it has loaded. See `dialog.tsx`. */

function PopupHost(props: DialogPopupProps) {
  const loaded = loadedPopup()
  const module = loaded instanceof Promise ? React.use(loaded) : loaded
  return <module.default {...props} />
}

export type DialogContentProps = Omit<DialogPopupProps, "open" | "onOpenChange" | "children"> & {
  children?: React.ReactNode
  showCloseButton?: boolean
  /** `none` for a dialog that draws its own surface (the lightbox, a palette); by default HeroUI's overlay surface. */
  material?: "overlay" | "none"
  /** The close is over and nothing of the dialog is left on the page: the exit has played and the box is gone, or
   *  there was no box yet (its code was still loading, or could not load). For a caller that stops rendering the
   *  dialog only then. An unmount while open (the page left) is not an exit and reports nothing. */
  onExited?: () => void
}

/** Marks the box as on the page, from inside it: it mounts with the box and unmounts when React Aria drops the box
 *  at the end of its exit. */
function BoxPresence({ shown, onGone }: { shown: React.RefObject<boolean>; onGone: () => void }): null {
  React.useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
      onGone()
    }
  }, [shown, onGone])
  return null
}

/** Calls `onExited` once per close, when the box has gone, or at once when no box was shown. */
function useExitReport(open: boolean, onExited: (() => void) | undefined) {
  const latest = React.useRef(onExited)
  latest.current = onExited
  const openNow = React.useRef(open)
  openNow.current = open
  const boxShown = React.useRef(false)
  // Nothing to report until it has opened; each open arms one report.
  const reported = React.useRef(true)
  if (open) reported.current = false
  const report = React.useCallback(() => {
    if (reported.current || openNow.current) return
    reported.current = true
    latest.current?.()
  }, [])
  React.useEffect(() => {
    if (!open && !boxShown.current) report()
  }, [open, report])
  return { boxShown, report }
}

/** The ids the popup names itself and is described by: the title and description that are mounted, unless the caller
 *  named the dialog itself. An `aria-describedby` that is present and undefined opts out of the description, as it
 *  did in Radix. */
function useDialogNames(props: Pick<DialogContentProps, "aria-label" | "aria-labelledby" | "aria-describedby">, root: DialogRoot) {
  const described = "aria-describedby" in props ? props["aria-describedby"] : root.hasDescription ? root.descriptionId : undefined
  const named = props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined
  const labelled = named || !root.hasTitle ? props["aria-labelledby"] : root.titleId
  return { "aria-describedby": described, "aria-labelledby": labelled }
}

/** Whether the popup's chunk failed to load for this open. A fresh open clears it. */
function useLoadFailure(open: boolean) {
  const [failed, setFailed] = React.useState(false)
  // Cleared while rendering, so it lands before the attempt it allows and cannot clear the failure of that attempt.
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      retryFailedLoad()
      setFailed(false)
    }
  }
  return [failed, setFailed] as const
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  material = "overlay",
  placement = "center",
  overlayClassName,
  id,
  onExited,
  ...props
}: DialogContentProps) {
  const root = useDialogRoot()
  const [failed, setFailed] = useLoadFailure(root.open)
  const names = useDialogNames(props, root)
  const exit = useExitReport(root.open, onExited)
  if (!root.hasOpened || failed) return null
  return (
    <DialogLoadBoundary
      what="The dialog"
      onFailed={() => {
        setFailed(true)
        root.change(false)
      }}
    >
      <React.Suspense fallback={root.open ? <DialogLoadingScrim className={overlayClassName} /> : null}>
        <PopupHost
          data-slot="dialog-content"
          open={root.open}
          onOpenChange={root.change}
          overlayClassName={overlayClassName}
          placement={placement}
          id={id ?? root.contentId}
          className={cn(material === "overlay" && "bg-overlay shadow-overlay", className)}
          {...props}
          {...names}
        >
          <BoxPresence shown={exit.boxShown} onGone={exit.report} />
          {children}
          {showCloseButton && <DialogCloseButton />}
        </PopupHost>
      </React.Suspense>
    </DialogLoadBoundary>
  )
}

/** The corner X. Last in the box, so the first control of the content is the first in the tab order. For a finger it
 *  answers 6px further out on every side than it is drawn, which makes it 44px. */
function DialogCloseButton() {
  return (
    <DialogClose className="focus-outline absolute top-4 right-4 grid size-8 place-items-center rounded-full text-[var(--text-tertiary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)] hover:text-[var(--text-primary)] disabled:pointer-events-none pointer-coarse:after:absolute pointer-coarse:after:-inset-1.5 pointer-coarse:after:content-[''] [&_svg]:pointer-events-none [&_svg]:shrink-0">
      <XIcon size={16} aria-hidden />
      <span className="sr-only">Close</span>
    </DialogClose>
  )
}

