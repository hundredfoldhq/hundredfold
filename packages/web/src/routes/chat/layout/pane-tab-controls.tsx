import { useState, type MouseEvent, type ReactNode, type RefObject, type WheelEvent } from 'react'
import { Pencil, Pin, X } from '@/components/ui/icon'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, PointMenu } from '@/components/ui/context-menu'
import { SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS, SESSION_MENU_SEPARATOR_CLASS } from '@/components/chat/session-row-menu'
import type { PaneTabActions } from '@/components/chat/pane-tabs-context'
import type { PaneTabItem } from './pane-tab-strip'

/** The pieces of a tab's pinning that a strip's tab and a lone pane's title bar share: the buttons that pin
 * and unpin it, and the menu that offers them (right-click, or Shift+F10 / the Menu key on the focused tab). */

const GLYPH_CLASS = 'grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-opacity duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]'

/** On a mouse the glyph takes no room until the tab is hovered or focused; on a touchscreen, which has no hover, it always shows.
 * The negative margin cancels the tab's flex gap while it is collapsed so it costs no space at all. */
const REVEAL_CLASS = 'transition-[width,margin,opacity] hoverable:w-0 hoverable:-ml-1.5 hoverable:overflow-hidden hoverable:opacity-0 hoverable:group-hover/pane-tab:ml-0 hoverable:group-hover/pane-tab:w-4 hoverable:group-hover/pane-tab:opacity-100 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:ml-0 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:w-4 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:opacity-100 hoverable:focus-visible:ml-0 hoverable:focus-visible:w-4 hoverable:focus-visible:opacity-100'

/**
 * In a strip, a tab's buttons are shortcuts for the pointer alone, hidden from assistive tech: a tablist may hold
 * nothing but tabs, so a named button beside a tab is invalid there (axe aria-required-children), as one inside it
 * is (nested-interactive). The keyboard and a screen reader reach the same actions on the tab itself: Delete closes
 * it, and its menu (Shift+F10 or the Menu key) pins, unpins, renames and closes it. A lone pane's title bar is no
 * tablist, and its button stays a named button.
 */
const pointerOnlyProps = (pointerOnly: boolean) => (pointerOnly ? { 'aria-hidden': true } : {})

/** The pin button of an unpinned tab: out of sight (and out of the tab's width) until the tab is hovered or focused on a mouse; always there on touch. */
export function TabPinButton({ title, onPin, pointerOnly = false }: { title: string; onPin: () => void; pointerOnly?: boolean }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      {...pointerOnlyProps(pointerOnly)}
      data-pane-focus-preserving
      data-pane-tab-pin
      aria-label={`Pin tab ${title}`}
      onClick={(event) => { event.stopPropagation(); onPin() }}
      onMouseDown={(event) => event.stopPropagation()}
      className={`${GLYPH_CLASS} ${REVEAL_CLASS}`}
    >
      <Pin size={11} aria-hidden />
    </button>
  )
}

/** A pinned tab's pin glyph, which stands where its close button would and unpins it. */
export function TabUnpinButton({ title, onUnpin, className = '', pointerOnly = false }: { title: string; onUnpin: () => void; className?: string; pointerOnly?: boolean }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      {...pointerOnlyProps(pointerOnly)}
      data-pane-focus-preserving
      data-pane-tab-unpin
      aria-label={`Unpin tab ${title}`}
      onClick={(event) => { event.stopPropagation(); onUnpin() }}
      onMouseDown={(event) => event.stopPropagation()}
      className={`${GLYPH_CLASS} ${className}`}
    >
      <Pin size={11} aria-hidden className="fill-current" />
    </button>
  )
}

/** The close button of a lone pane's title bar, or its unpin glyph when the tab is pinned (which a user cannot close). */
export function PaneTitleTabButton({ title, actions, onClose }: { title: string; actions: PaneTabActions | null; onClose: () => void }) {
  if (actions?.pinned) return <TabUnpinButton title={title} onUnpin={actions.unpin} className="size-[26px]" />
  return (
    <button
      type="button"
      data-pane-focus-preserving
      aria-label={`Close ${title}`}
      onClick={(event) => { event.stopPropagation(); onClose() }}
      className="grid size-[26px] shrink-0 place-items-center rounded-[var(--radius-sm)] border-0 bg-transparent text-[var(--text-secondary)] opacity-0 transition-[color,opacity] duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover/doc-pane:opacity-100"
    >
      <X size={14} aria-hidden />
    </button>
  )
}

/**
 * The items of a tab's menu: Rename when there is a way to rename (`onRename`), and with a tab open (`actions`)
 * Pin tab / Unpin tab, and Close tab unless the tab cannot be closed. `after` is what the element that opens it adds
 * of its own (a console row's Delete console), set apart below.
 */
function TabMenuContent({ actions, onRename, after }: { actions: PaneTabActions | null; onRename?: () => void; after?: ReactNode }) {
  return (
    <ContextMenuContent className={SESSION_MENU_CONTENT_CLASS} aria-label="Tab menu">
      {onRename ? (
        <ContextMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={onRename}>
          <Pencil aria-hidden />
          Rename
        </ContextMenuItem>
      ) : null}
      {actions ? (
        <ContextMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={actions.pinned ? actions.unpin : actions.pin}>
          <Pin aria-hidden />
          {actions.pinned ? 'Unpin tab' : 'Pin tab'}
        </ContextMenuItem>
      ) : null}
      {actions?.canClose ? (
        <ContextMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={actions.close}>
          <X aria-hidden />
          Close tab
        </ContextMenuItem>
      ) : null}
      {after ? <><ContextMenuSeparator className={SESSION_MENU_SEPARATOR_CLASS} />{after}</> : null}
    </ContextMenuContent>
  )
}

/** Rename is offered on a tab only when the tab has a title of its own to change. */
const tabRename = (actions: PaneTabActions, onRename?: () => void) => (actions.rename ? onRename : undefined)

/**
 * The tab menu around the one element that opens it, for whatever stands for a tab: a strip's tab (PaneTabMenu), or a
 * row in a list that names a tab by its id, open or not (the consoles list). With nothing to offer it is no menu.
 */
export function TabContextMenu({ actions, onRename, after, children }: { actions: PaneTabActions | null; onRename?: () => void; after?: ReactNode; children: ReactNode }) {
  if (!actions && !onRename && !after) return <>{children}</>
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <TabMenuContent actions={actions} onRename={onRename} after={after} />
    </ContextMenu>
  )
}

/** A tab's context menu around the one element that opens it (a tab of a strip, which the keyboard can reach). */
export function PaneTabMenu({ actions, onRename, children }: { actions: PaneTabActions | null; onRename?: () => void; children: ReactNode }) {
  if (!actions) return <>{children}</>
  return <TabContextMenu actions={actions} onRename={tabRename(actions, onRename)}>{children}</TabContextMenu>
}

/**
 * The same menu for a lone pane's title bar, as a handler for the bar and a menu to render beside it,
 * so the bar keeps its place in the tree whether or not it has a menu (a strip replacing it, a tab
 * not yet in the layout) and nothing inside it remounts.
 */
export function useTabPointMenu(actions: PaneTabActions | null, onRename?: () => void): { onContextMenu?: (event: MouseEvent) => void; menu: ReactNode } {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  if (!actions) return { menu: null }
  return {
    onContextMenu: (event) => { event.preventDefault(); setPoint({ x: event.clientX, y: event.clientY }) },
    menu: point ? (
      <PointMenu point={point} onOpenChange={(open) => { if (!open) setPoint(null) }}>
        <TabMenuContent actions={actions} onRename={tabRename(actions, onRename)} />
      </PointMenu>
    ) : null,
  }
}

function TabCloseButton({ title, active, giveWay, onClose }: { title: string; active: boolean; giveWay: boolean; onClose: () => void }) {
  // A tab behind with an unread badge shows the badge, and the close button in its place on hover, so the tab
  // never changes width under the pointer.
  const shown = active ? 'opacity-100' : giveWay ? 'hoverable:hidden hoverable:group-hover/pane-tab:grid' : 'opacity-0 group-hover/pane-tab:opacity-100'
  return (
    <button
      type="button"
      tabIndex={-1}
      {...pointerOnlyProps(true)}
      data-pane-focus-preserving
      aria-label={`Close tab ${title}`}
      onClick={(event) => { event.stopPropagation(); onClose() }}
      onMouseDown={(event) => event.stopPropagation()}
      className={`grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-opacity duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] ${shown}`}
    >
      <X size={12} aria-hidden />
    </button>
  )
}

/** What the tab's context menu acts on; none when the strip was given no way to pin. A chat's tab can be renamed when the strip can. */
export function menuActions(tab: PaneTabItem, { onPin, onUnpin, onClose, onRename }: { onPin?: () => void; onUnpin?: () => void; onClose: () => void; onRename?: (title: string) => void }): PaneTabActions | null {
  if (!onPin || !onUnpin) return null
  const rename = onRename && !tab.kind ? onRename : undefined
  return { pinned: tab.pinned === true, canClose: tab.closable !== false, pin: onPin, unpin: onUnpin, close: onClose, rename }
}

export function tabTooltip(tab: PaneTabItem): string {
  return tab.filePath ?? tab.tooltip ?? tab.title
}

/** A strip tab's buttons, beside it in its pill and for the pointer alone (pointerOnlyProps): the pin glyph of a pinned one (which unpins it) or the pin button of an
 * unpinned one, and the close button of a tab that can be closed. */
export function TabControls({ tab, active, onClose, onPin, onUnpin }: { tab: PaneTabItem; active: boolean; onClose: () => void; onPin?: () => void; onUnpin?: () => void }) {
  return (
    <>
      {tab.pinned && onUnpin ? <TabUnpinButton title={tab.title} onUnpin={onUnpin} className={REVEAL_CLASS} pointerOnly /> : null}
      {!tab.pinned && onPin ? <TabPinButton title={tab.title} onPin={onPin} pointerOnly /> : null}
      {tab.closable === false ? null : <TabCloseButton title={tab.title} active={active} giveWay={(tab.state?.unread ?? 0) > 0} onClose={onClose} />}
    </>
  )
}

const TAB_CLASS = 'group/pane-tab relative flex shrink-0 cursor-default select-none items-center gap-1.5 px-2 text-[length:var(--text-footnote)] font-medium transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] has-[[role=tab]:focus-visible]:outline has-[[role=tab]:focus-visible]:outline-2 has-[[role=tab]:focus-visible]:-outline-offset-2 has-[[role=tab]:focus-visible]:outline-[var(--focus-ring)] data-[drop-before]:shadow-[inset_2px_0_0_var(--accent)] data-[drop-after]:shadow-[inset_-2px_0_0_var(--accent)]'

/** The tab itself inside its cell: the face, filling the pill up to the buttons, its focus drawn on the cell. */
export const TAB_FACE_CLASS = 'flex min-w-0 flex-1 items-center gap-1.5 self-stretch outline-none'

/** A divider after the tab, setting a run apart from what follows (the app tabs, the pinned tabs). */
const DIVIDER_AFTER = "mr-1.5 after:pointer-events-none after:absolute after:-right-1 after:top-1.5 after:bottom-1.5 after:w-px after:bg-[var(--separator)] after:content-['']"

function tabLook(tab: PaneTabItem, active: boolean): string {
  // The shown tab is raised out of the strip's well, as HeroUI draws a segmented tab.
  if (active) return 'bg-[var(--surface)] text-[var(--text-primary)] shadow-[var(--shadow-subtle)]'
  // The Todo's own tab heads its run in a stronger tint of it.
  if (tab.groupHead) return 'bg-[color-mix(in_oklab,var(--accent)_20%,var(--surface-secondary))] text-[var(--accent-soft-foreground)] hover:bg-[color-mix(in_oklab,var(--accent)_28%,var(--surface-secondary))]'
  return 'text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]'
}

/**
 * A tab as the mock-ups draw it: a rounded pill, the shown one raised. Every tab keeps a readable width, pinned or
 * not (a pinned one carries the pin mark: pane-tab-face.tsx), except a page not in front, which is its glyph alone
 * (plan D9). A tab inside a Todo's run is a step shorter, so the run's tint shows around it.
 */
export function tabClassName(tab: PaneTabItem, active: boolean, dividerAfter: boolean, appLast = false): string {
  const iconOnly = tab.kind === 'app' && !active
  const width = iconOnly ? 'min-w-7 justify-center px-1.5' : 'max-w-[200px] min-w-[96px]'
  const size = tab.group ? 'h-6 rounded-[9px]' : 'h-7 rounded-[10px]'
  return `${TAB_CLASS} ${size} ${width} ${dividerAfter || appLast ? DIVIDER_AFTER : ''} ${tabLook(tab, active)}`
}

/** The divider follows a pinned tab when an unpinned one comes after it. */
export function endsPinnedRun(tabs: readonly PaneTabItem[], index: number): boolean {
  return tabs[index].pinned === true && index < tabs.length - 1 && tabs[index + 1].pinned !== true
}

/** Vertical wheel scrolls the strip sideways, as editor tab strips do. */
export function sidewaysWheel(listRef: RefObject<HTMLElement | null>) {
  return (event: WheelEvent) => {
    if (listRef.current && Math.abs(event.deltaX) < Math.abs(event.deltaY)) listRef.current.scrollLeft += event.deltaY
  }
}
