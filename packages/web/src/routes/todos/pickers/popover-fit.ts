export interface PopoverBox {
  top: number
  right: number
  bottom: number
}

export interface PopoverFit {
  shift: number
  shiftLeft: number
  maxHeight?: number
}

const GAP = 8

/**
 * How far a popover drawn at `rect` moves to stay inside `box`. It keeps the selected row over the anchor when it
 * can, moves up or down when the box is short, and past that scrolls inside itself rather than being cut off.
 */
export function fitPopover(rect: { top: number; right: number; bottom: number }, box: PopoverBox): PopoverFit {
  const overflowBottom = rect.bottom - (box.bottom - GAP)
  const overflowTop = box.top + GAP - rect.top
  let shift = 0
  if (overflowBottom > 0) shift = -Math.min(overflowBottom, Math.max(0, rect.top - box.top - GAP))
  else if (overflowTop > 0) shift = overflowTop
  return {
    shift,
    shiftLeft: Math.max(0, rect.right - (box.right - GAP)),
    maxHeight: box.bottom - GAP - (rect.top + shift),
  }
}
