import * as React from "react"
import { Slot } from "./slot"
import { Dialog, DialogTrigger, OverlayTriggerStateContext } from "react-aria-components/Dialog"
import { Popover as AriaPopover, PopoverContext } from "react-aria-components/Popover"
import { Pressable } from "react-aria-components/Pressable"

import { cn } from "@/lib/utils"
import { useClosesOnOutsidePress } from "./use-closes-on-outside-press"
import { placementOf, type Align, type OverlayDomProps, type Side } from "./overlay-placement"

/**
 * The popover, in two modes: opened by a click (below), or by hover and focus
 * (`HoverPopover`, further down). A click-to-open popover over React Aria's Popover and Dialog, in HeroUI's
 * popover classes (not its component, which adds a variants runtime for the same
 * markup). The content is a `dialog` named by `aria-label`: focus moves into it
 * on open and returns to the trigger on close, Escape closes it, and the trigger
 * carries `aria-expanded`, `aria-controls` and `aria-haspopup`.
 *
 * It is not modal, as the Radix popover it replaces was not: the page behind it
 * stays live and unhidden, and a press outside closes it and goes on to what it
 * landed on. React Aria's modal popover would put an underlay over the page,
 * which swallows that press, and, being a React child of the trigger's
 * ancestors, would hand it to their handlers (a chat pane would take focus from
 * the pane the user clicked). So the outside press is closed here instead.
 *
 * Same parts and props as the Radix popover, except `collisionPadding` is the
 * `containerPadding` React Aria takes and `className` lands on the dialog (the
 * card's content: its width, padding, a `max-h-*` and `overflow-*`), because
 * React Aria sets an inline `max-height` on the surface that no class beats.
 * The trigger is a `Pressable`: it must be a native button or link, or
 * something that passes `ref` and the DOM props through.
 */

function Popover({
  open,
  defaultOpen,
  onOpenChange,
  children,
}: {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: React.ReactNode
}) {
  return (
    <DialogTrigger isOpen={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {children}
    </DialogTrigger>
  )
}

function PopoverTrigger({
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button"
  return (
    <Pressable>
      <Comp data-slot="popover-trigger" aria-haspopup="dialog" type={asChild ? undefined : "button"} {...props} />
    </Pressable>
  )
}

/** The popover's trigger, from the context React Aria's trigger provides. */
function useTriggerRef(): React.RefObject<Element | null> | undefined {
  const context = React.useContext(PopoverContext) as { triggerRef?: React.RefObject<Element | null> } | null
  return context?.triggerRef
}

/** Closes the popover on a press that lands outside both it and its trigger (a press on the trigger is the
 *  trigger's own toggle). */
function useClosesOnOutsideOf(surface: React.RefObject<HTMLElement | null>, triggerRef: React.RefObject<Element | null> | undefined) {
  const state = React.useContext(OverlayTriggerStateContext)
  useClosesOnOutsidePress({
    isOpen: state?.isOpen ?? false,
    close: state?.close,
    isInside: (target) => Boolean(surface.current?.contains(target) || triggerRef?.current?.contains(target)),
  })
}

type PopoverContentProps = OverlayDomProps & {
  children?: React.ReactNode
  side?: Side
  align?: Align
  sideOffset?: number
  collisionPadding?: number
  "aria-label": string
}

function PopoverContent({
  className,
  side = "bottom",
  align = "start",
  sideOffset = 8,
  collisionPadding = 8,
  "aria-label": ariaLabel,
  children,
  ...props
}: PopoverContentProps) {
  const surface = React.useRef<HTMLElement | null>(null)
  const triggerRef = useTriggerRef()
  useClosesOnOutsideOf(surface, triggerRef)
  return (
    <AriaPopover
      ref={surface}
      data-slot="popover-content"
      isNonModal
      // Focus moving from the dialog to the trigger is the start of the trigger's own press, which
      // toggles the popover shut; closing on that blur would let the press open it again.
      shouldCloseOnInteractOutside={(element) => !triggerRef?.current?.contains(element)}
      placement={placementOf(side, align)}
      offset={sideOffset}
      containerPadding={collisionPadding}
      className="popover overflow-hidden"
      {...props}
    >
      <Dialog aria-label={ariaLabel} className={cn("outline-none", className)}>
        {children}
      </Dialog>
    </AriaPopover>
  )
}

/* ---- Beside something that is not its trigger ---------------------------- */

/** What has opened over the page on its own layer: a press in it is not a press outside what opened it. */
const OVERLAY = '[data-slot="popover-content"], [data-slot="select-content"], [data-slot="field-list"], [role="dialog"], [role="listbox"], [role="menu"]'

export const inAnOverlay = (target: Element | Node): boolean => {
  const element = target instanceof Element ? target : target.parentElement
  return element !== null && element.closest(OVERLAY) !== null
}

/** Whether a close comes from somebody asking for it: Escape, or a press on something in the popover (its hidden Dismiss button). */
function useAskedToClose(surface: React.RefObject<HTMLElement | null>): () => boolean {
  const asking = React.useRef(false)
  React.useEffect(() => {
    const ask = () => {
      asking.current = true
      setTimeout(() => { asking.current = false })
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") ask() }
    const onClick = (event: MouseEvent) => { if (surface.current?.contains(event.target as Node)) ask() }
    document.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("click", onClick, true)
    return () => {
      document.removeEventListener("keydown", onKeyDown, true)
      document.removeEventListener("click", onClick, true)
    }
  }, [surface])
  return React.useCallback(() => asking.current, [])
}

/**
 * The same popover for something opened by other means than its trigger's press: a form beside the slot of a calendar it
 * is about. It is open for as long as it is mounted, is placed by `anchor`, and closes on Escape. `holds` keeps it open
 * when the press or the focus goes elsewhere (a form somebody has begun to fill in). `toggledByAnchor` says the anchor
 * opens and closes it, so a press on the anchor is that toggle and not a press outside.
 */
function AnchoredPopover({ anchor, onClose, holds, toggledByAnchor, side = "right", align = "start", className, "aria-label": ariaLabel, children }: {
  anchor: React.RefObject<Element | null>
  onClose: () => void
  holds?: () => boolean
  toggledByAnchor?: boolean
  side?: Side
  align?: Align
  className?: string
  "aria-label": string
  children?: React.ReactNode
}) {
  const surface = React.useRef<HTMLElement | null>(null)
  const asked = useAskedToClose(surface)
  const stays = React.useCallback((target: Element | Node) => {
    const own = surface.current?.contains(target) || (toggledByAnchor && anchor.current?.contains(target))
    return Boolean(own) || inAnOverlay(target) || Boolean(holds?.())
  }, [holds, anchor, toggledByAnchor])
  useClosesOnOutsidePress({ isOpen: true, close: onClose, isInside: stays })
  return (
    <AriaPopover
      ref={surface}
      data-slot="popover-content"
      isOpen
      isNonModal
      triggerRef={anchor}
      // React Aria also closes it when what the anchor is in scrolls, which nobody asked for.
      onOpenChange={(open) => { if (!open && (asked() || !holds?.())) onClose() }}
      shouldCloseOnInteractOutside={(element) => !stays(element)}
      placement={placementOf(side, align)}
      offset={8}
      containerPadding={8}
      className="popover overflow-hidden"
    >
      <Dialog aria-label={ariaLabel} className={cn("outline-none", className)}>{children}</Dialog>
    </AriaPopover>
  )
}

/** A field's own list of choices, under it: focus stays in the field, which says which choice is the active one. */
function FieldList({ anchor, onClose, className, children }: {
  anchor: React.RefObject<Element | null>
  onClose: () => void
  className?: string
  children?: React.ReactNode
}) {
  return (
    <AriaPopover
      data-slot="field-list"
      trigger="ComboBox"
      isOpen
      isNonModal
      triggerRef={anchor}
      onOpenChange={(open) => { if (!open) onClose() }}
      shouldCloseOnInteractOutside={(element) => !anchor.current?.contains(element)}
      placement="bottom start"
      offset={6}
      containerPadding={8}
      className={cn("popover overflow-hidden ring-1 ring-[var(--border)]", className)}
    >
      {children}
    </AriaPopover>
  )
}

/* ---- Hover and focus mode ----------------------------------------------- */

/**
 * The popover's hover and focus mode (`hover-card.tsx` keeps its old names): a
 * read that opens beside its trigger on hover or focus and goes when the
 * pointer or focus leaves, drawn by React Aria's Popover (positioning, flipping,
 * the portal and the exit) in the same HeroUI popover classes as the click mode. It is not a dialog and
 * not modal: nothing inside takes focus, the page stays live, and the trigger
 * is linked to the card with `aria-describedby` while it is open.
 *
 * Opens after `openDelay` on pointer-enter or focus (a touch pointer never
 * opens it), closes after `closeDelay` on pointer-leave or blur, and closes at
 * once on Escape, wherever focus is; after Escape it stays shut until the
 * pointer or focus has left and come back. Controlled with `open` and
 * `onOpenChange`, or left to itself.
 */

interface HoverPopoverState {
  open: boolean
  id: string
  triggerRef: React.RefObject<HTMLElement | null>
  /** Ask to open (true) or close (false) after the matching delay. */
  intend: (open: boolean) => void
  /** Close now and stay shut until the next time the trigger is entered (Escape). */
  dismiss: () => void
  /** Close now, and let the pointer or focus open it again (React Aria closed it: a scroll). */
  close: () => void
  /** Keep the card where it is: the pointer has crossed onto it. */
  hold: () => void
}

const HoverPopoverContext = React.createContext<HoverPopoverState | null>(null)

function useHoverPopoverState(): HoverPopoverState {
  const state = React.useContext(HoverPopoverContext)
  if (!state) throw new Error("HoverPopover parts must be rendered inside <HoverPopover>")
  return state
}

/** Open and close intent with its delays, and Escape. `intend(true)` opens the
 *  card after `openDelay` unless it was dismissed since the pointer or focus last
 *  left; `intend(false)` closes it after `closeDelay`; `hold` cancels a pending
 *  change; `dismiss` closes it now. */
function useHoverIntent({
  open,
  set,
  openDelay,
  closeDelay,
}: {
  open: boolean
  set: (open: boolean) => void
  openDelay: number
  closeDelay: number
}) {
  const timer = React.useRef<number | undefined>(undefined)
  const dismissed = React.useRef(false)
  const openRef = React.useRef(open)
  openRef.current = open

  const clear = React.useCallback(() => window.clearTimeout(timer.current), [])
  const intend = React.useCallback(
    (next: boolean) => {
      clear()
      if (next && dismissed.current) return
      if (!next) dismissed.current = false
      if (next === openRef.current) return
      timer.current = window.setTimeout(() => set(next), next ? openDelay : closeDelay)
    },
    [clear, set, openDelay, closeDelay],
  )
  const dismiss = React.useCallback(() => {
    clear()
    dismissed.current = true
    set(false)
  }, [clear, set])

  React.useEffect(() => clear, [clear])
  // Escape closes the card wherever focus is: a card opened by the pointer
  // leaves focus elsewhere, and it still has to be dismissible.
  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) dismiss()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, dismiss])
  const close = React.useCallback(() => {
    clear()
    set(false)
  }, [clear, set])
  return { intend, dismiss, close, hold: clear }
}

function HoverPopover({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  openDelay = 700,
  closeDelay = 300,
  children,
}: {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  openDelay?: number
  closeDelay?: number
  children?: React.ReactNode
}) {
  const id = React.useId()
  const triggerRef = React.useRef<HTMLElement | null>(null)
  const [inner, setInner] = React.useState(defaultOpen)
  const open = openProp ?? inner
  const openRef = React.useRef(open)
  openRef.current = open
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const set = React.useCallback((next: boolean) => {
    if (next === openRef.current) return
    openRef.current = next
    setInner(next)
    onOpenChangeRef.current?.(next)
  }, [])
  const { intend, dismiss, close, hold } = useHoverIntent({ open, set, openDelay, closeDelay })

  const state = React.useMemo<HoverPopoverState>(
    () => ({ open, id, triggerRef, intend, dismiss, close, hold }),
    [open, id, intend, dismiss, close, hold],
  )
  return <HoverPopoverContext.Provider value={state}>{children}</HoverPopoverContext.Provider>
}

/** The element that opens the card. With `asChild` its props go to the one
 *  child, as in the other adapters; the child must forward `ref`. */
function HoverPopoverTrigger({
  asChild = false,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  ...props
}: React.ComponentProps<"a"> & { asChild?: boolean }) {
  const { open, id, triggerRef, intend } = useHoverPopoverState()
  const Comp = asChild ? Slot : "a"
  return (
    <Comp
      data-slot="hover-card-trigger"
      ref={triggerRef as React.Ref<HTMLAnchorElement>}
      aria-describedby={open ? id : undefined}
      onPointerEnter={(event: React.PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event)
        if (event.pointerType !== "touch") intend(true)
      }}
      onPointerLeave={(event: React.PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(event)
        intend(false)
      }}
      onFocus={(event: React.FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event)
        intend(true)
      }}
      onBlur={(event: React.FocusEvent<HTMLAnchorElement>) => {
        onBlur?.(event)
        intend(false)
      }}
      {...props}
    />
  )
}

function HoverPopoverContent({
  className,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  alignOffset = 0,
  collisionPadding = 8,
  children,
  ...props
}: Omit<OverlayDomProps, "onPointerEnter" | "onPointerLeave"> & {
  children?: React.ReactNode
  side?: Side
  align?: Align
  sideOffset?: number
  alignOffset?: number
  collisionPadding?: number
}) {
  const { open, id, triggerRef, intend, close, hold } = useHoverPopoverState()
  return (
    <AriaPopover
      data-slot="hover-card-content"
      isOpen={open}
      // React Aria closes a non-modal popover when something above its trigger
      // scrolls. That is not a dismissal: the pointer or focus may open it again.
      onOpenChange={(next) => {
        if (!next) close()
      }}
      triggerRef={triggerRef}
      isNonModal
      placement={placementOf(side, align)}
      offset={sideOffset}
      crossOffset={alignOffset}
      containerPadding={collisionPadding}
      onPointerEnter={hold}
      onPointerLeave={() => intend(false)}
      className={cn("popover motion-reduce:animate-none", className)}
      {...props}
    >
      {/* The trigger's `aria-describedby` names this: React Aria's popover takes no
          id or role of its own, and it adds a visually hidden dismiss button that
          must stay outside a `tooltip`. */}
      <div id={id} role="tooltip">
        {children}
      </div>
    </AriaPopover>
  )
}

export { AnchoredPopover, FieldList, Popover, PopoverTrigger, PopoverContent, HoverPopover, HoverPopoverTrigger, HoverPopoverContent }
