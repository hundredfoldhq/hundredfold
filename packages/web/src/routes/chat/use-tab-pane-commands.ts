import { useRegisterCommands } from '@/lib/commands'
import { focusedGroup, focusPaneByKey, groupsOf, measurePane, neighbourPaneKey, paneKeyOf, selectTab, splitRightLayout } from './layout'
import { viewportCap } from './layout/use-split-working-set'
import type { SplitLayoutControls } from './layout/use-split-working-set'
import type { SplitLayout } from './layout/split-layout'

export interface TabPaneCommandActions {
  split: SplitLayoutControls
  /** A phone has one pane at a time: nothing to split, nowhere to move focus. */
  mobile: boolean
  /** The page's close all, and whether there is a tab for it to close. */
  closeAll: () => void
  canCloseAll: boolean
  /** The page's close others (the route follows the tab left in front), and whether there is a tab for it to close. */
  closeOthers: () => void
  canCloseOthers: boolean
  /** Moves the route to a chat, as focusing its pane does. */
  focusChat: (sessionId: string) => void
}

/**
 * How long the keyboard keeps looking for the pane it follows, and how long it holds it once there. Each is spent only
 * when the frames are too: a palette hands focus back some frames after its command, and a busy page draws few of
 * them in that time.
 */
const FOCUS_SEARCH_MS = 800
const FOCUS_HOLD_MS = 250
const FOCUS_HOLD_FRAMES = 15
const FOCUS_LEAST_FRAMES = 60

/** Whether the focus is somewhere a pane move may take it from: nowhere, a composer (the old pane's, or the one the palette gave focus back to), or a dialog on its way out. */
function focusIsStealable(active: Element | null): boolean {
  return !active || active === document.body || active.matches('[data-chat-textarea]') || active.closest('[role="dialog"]') !== null
}

/** How long, in time and in frames, the composer has been held without a break. */
function composerHold(): { keep: (now: number) => boolean; lose: () => void } {
  let since: number | null = null
  let frames = 0
  return {
    // False once it has been held for long enough.
    keep: (now) => {
      since ??= now
      frames += 1
      return frames < FOCUS_HOLD_FRAMES || now - since < FOCUS_HOLD_MS
    },
    lose: () => {
      since = null
      frames = 0
    },
  }
}

let followRun = 0

const endFollow = () => { followRun += 1 }

/**
 * A pane move is over at the reader's own next press or key: where they go from there is theirs, and the hold must not
 * take it back. A screen reader's click comes with no press. The input that ran the command has passed this listener by
 * the time it is added, so it does not count.
 */
function endFollowOnInput(): void {
  for (const type of ['pointerdown', 'keydown', 'click'] as const) window.addEventListener(type, endFollow, { capture: true, once: true })
}

/**
 * Follows a pane move with the keyboard: the composer of the pane `key`, ready to type in. The pane is active, and its
 * composer on screen, some frames after the layout moves (the route commits as a transition), and a palette gives focus
 * back to the composer it took it from after its command ran, which pulls the layout's focus back to that pane. So it
 * looks for the composer until it is there, and holds it for a moment against such a late return, putting the layout's
 * focus (`refocus`) back with it. A newer move ends the one still holding.
 */
function focusPaneComposer(key: string, refocus: () => void): void {
  const pane = `[data-testid="chat-grid"] [data-chat-grid-pane="${CSS.escape(key)}"]`
  const run = ++followRun
  endFollowOnInput()
  const started = performance.now()
  let frames = 0
  const hold = composerHold()
  const within = (now: number, ms: number) => frames < FOCUS_LEAST_FRAMES || now - started < ms
  // One look: false once it is over (the composer is held, or was never found).
  const look = (now: number): boolean => {
    const composer = document.querySelector<HTMLElement>(`${pane} [data-chat-textarea]`)
    const active = document.querySelector(pane)?.getAttribute('data-grid-active') === 'true'
    if (composer && active && document.activeElement === composer) return hold.keep(now)
    hold.lose()
    if (!composer) return within(now, FOCUS_SEARCH_MS)
    // The layout's focus may have been pulled back with the keyboard's, so it goes back first.
    if (!active || focusIsStealable(document.activeElement)) refocus()
    if (focusIsStealable(document.activeElement)) composer.focus()
    return true
  }
  const step = () => {
    if (run !== followRun) return
    frames += 1
    if (look(performance.now()) && within(performance.now(), FOCUS_SEARCH_MS + FOCUS_HOLD_MS)) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

/** What a split of the pane `key` has to fit, as the pane is drawn. Outside a measured grid nothing is known to fit, as the layout menu says of every option. */
function roomFor(layout: SplitLayout, key: string) {
  const pane = document.querySelector<HTMLElement>(`[data-testid="chat-grid"] [data-chat-grid-pane="${CSS.escape(key)}"]`)
  const drawn = measurePane(pane, layout)
  return { columns: drawn?.columns ?? 1, room: { box: drawn?.box ?? { width: 0, height: 0 }, gap: drawn?.gap ?? 0, cap: viewportCap() } }
}

/**
 * The tab and pane commands the chat page owns (lib/commands/catalog.ts says what each is and which keys run it):
 * close all and close others, split right, and focus the pane to the left or right. The palette hides a command
 * whose `enabled` is false, so a phone never offers the pane ones.
 */
export function useTabPaneCommands({ split, mobile, closeAll, canCloseAll, closeOthers, canCloseOthers, focusChat }: TabPaneCommandActions): void {
  const { layout } = split
  const panes = groupsOf(layout).length

  const splitRight = () => {
    const group = focusedGroup(layout)
    if (!group) return
    const { columns, room } = roomFor(layout, paneKeyOf(group, layout.focusHistory))
    const after = splitRightLayout(layout, group.id, columns, room)
    if (after === layout) return
    split.splitRight(group.id, columns, room)
    // The new pane takes focus, and the route follows it, as a layout menu snap does.
    const target = focusedGroup(after)
    if (!target) return
    const follow = () => selectTab(after, target.activeTab, split.show, focusChat)
    follow()
    focusPaneComposer(paneKeyOf(target, after.focusHistory), follow)
  }

  const focusBeside = (direction: 1 | -1) => {
    const group = focusedGroup(layout)
    const key = group ? neighbourPaneKey(paneKeyOf(group, layout.focusHistory), direction) : null
    if (!key) return
    const follow = () => focusPaneByKey(split, key, focusChat)
    follow()
    focusPaneComposer(key, follow)
  }

  useRegisterCommands({
    'close-all-tabs': { run: closeAll, enabled: canCloseAll },
    'close-other-tabs': { run: closeOthers, enabled: canCloseOthers },
    'split-right': { run: splitRight, enabled: !mobile && panes > 0 },
    'focus-pane-left': { run: () => focusBeside(-1), enabled: !mobile && panes > 1 },
    'focus-pane-right': { run: () => focusBeside(1), enabled: !mobile && panes > 1 },
  })
}
