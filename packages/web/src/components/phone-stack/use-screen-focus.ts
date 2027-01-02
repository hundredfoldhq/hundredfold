import { useLayoutEffect, useRef, type MouseEvent } from 'react'
import type { Stack } from './stack'

const PRESSABLE = 'button, a[href], [tabindex], [role="button"], [role="link"], [role="menuitem"], [role="option"]'
/** Focus put back on one of these would bring the keyboard up on a screen somebody only returned to. */
const FIELD = 'input, textarea, select, [contenteditable="true"]'
const HEADING = 'h1, h2, [role="heading"]'

function focusNew(layer: HTMLElement): void {
  // A screen that has already put the focus somewhere of its own keeps it.
  if (layer.contains(document.activeElement)) return
  const target = layer.querySelector<HTMLElement>(HEADING) ?? layer
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus({ preventScroll: true })
}

type LayerOf = (id: string) => HTMLElement | undefined

/** The screen `was` is covered by `now`: its field lets go of the keyboard, and what was pressed is kept. */
function cover(element: LayerOf, was: string, now: string, pressed: HTMLElement | undefined): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null
  const inside = active && element(was)?.contains(active) ? active : null
  inside?.blur()
  const layer = element(now)
  if (layer) focusNew(layer)
  return pressed ?? inside
}

function uncover(kept: HTMLElement | undefined): void {
  if (kept?.isConnected && !kept.matches(FIELD)) kept.focus({ preventScroll: true })
}

/** An element that has left the page has no focus to be given back, and holding it holds its whole screen in memory. */
function forgetUnmounted(kept: Map<string, HTMLElement>): void {
  for (const [id, target] of kept) if (!target.isConnected) kept.delete(id)
}

/**
 * A push takes the focus off the field it is in, which puts the keyboard away, and gives it to the new screen's
 * heading; on the way back it returns to what was pressed.
 */
export function useScreenFocus(stack: Stack, element: LayerOf) {
  const pressed = useRef(new Map<string, HTMLElement>())
  const left = useRef(new Map<string, HTMLElement>())
  const previous = useRef<Stack>([])
  const topId = stack.at(-1)?.id

  // After every commit: a popped screen leaves the page once its slide is over, when the stack no longer changes.
  useLayoutEffect(() => {
    forgetUnmounted(pressed.current)
    forgetUnmounted(left.current)
  })

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = stack
    const was = before.at(-1)?.id
    const now = stack.at(-1)?.id
    if (!was || !now || was === now) return
    if (stack.some((screen) => screen.id === was)) {
      const from = cover(element, was, now, pressed.current.get(was))
      if (from) left.current.set(was, from)
    } else if (before.some((screen) => screen.id === now)) {
      uncover(left.current.get(now))
    }
    // Keyed on the screen on top: nothing else the stack does moves the focus.
  }, [topId])

  return (id: string, event: MouseEvent) => {
    const target = (event.target as Element).closest<HTMLElement>(PRESSABLE)
    if (target) pressed.current.set(id, target)
  }
}
