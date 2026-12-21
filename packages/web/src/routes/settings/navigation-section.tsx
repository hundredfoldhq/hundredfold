import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react"
import { appNavItems } from "@/apps/nav-items"
import { useApps } from "@/apps/use-apps"
import { Button } from "@/components/ui/button"
import { ChevronDown, ChevronUp, GripVertical, X } from "@/components/ui/icon"
import { useFeatures } from "@/hooks/use-features"
import { rowShift, useListDrag, type ListDragState } from "@/hooks/use-list-drag"
import { BOTTOM_BAR_PLACES, CONSOLES_NAV_ITEM, isContributed, navigationFor, type NavItem } from "@/lib/nav"
import { navigationOrderOf, reorderedList, type NavigationList } from "@/lib/nav-order"
import { Section, SettingsSelect, WellHint } from "./shared"

type Direction = "up" | "down"

const DRAG = { row: "[data-nav-row]", grip: "[data-nav-grip]" }
const ROW_BUTTON_CLASS = "size-[34px] min-h-0 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"

const orderable = (items: NavItem[]) => items.filter((item) => !isContributed(item))

function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** A moved row keeps the focus its operator gave it, so a second press moves it again. */
function useKeptFocus(listRef: RefObject<HTMLDivElement | null>) {
  const after = useRef<{ id: string; dir: Direction } | null>(null)
  useLayoutEffect(() => {
    const target = after.current
    after.current = null
    if (!target) return
    const row = listRef.current?.querySelector(`[data-nav-row="${target.id}"]`)
    const button = row?.querySelector<HTMLButtonElement>(`[data-nav-move="${target.dir}"]:not(:disabled)`)
      ?? row?.querySelector<HTMLButtonElement>("[data-nav-move]:not(:disabled)")
    button?.focus()
  })
  return (id: string, dir: Direction) => { after.current = { id, dir } }
}

function liftStyle(drag: ListDragState | null, index: number, reducedMotion: boolean): CSSProperties {
  const lifted = drag?.from === index
  return {
    transform: `translateY(${lifted ? drag.offsetY : rowShift(drag, index)}px)` + (lifted && !reducedMotion ? " scale(1.02)" : ""),
    transition: drag ? "none" : "transform var(--duration-fast) var(--ease-smooth)",
    boxShadow: lifted ? "var(--shadow-overlay)" : undefined,
    position: lifted ? "relative" : undefined,
    zIndex: lifted ? 1 : undefined,
  }
}

function MoveButton({ label, dir, disabled, onClick }: { label: string; dir: Direction; disabled: boolean; onClick: () => void }) {
  const Chevron = dir === "up" ? ChevronUp : ChevronDown
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} data-nav-move={dir} disabled={disabled} onClick={onClick} className={ROW_BUTTON_CLASS}>
      <Chevron size={16} aria-hidden />
    </Button>
  )
}

function ReorderRow({ list, item, place, note, action, style, onPointerDown, onMove }: {
  list: string
  item: NavItem
  place: { first: boolean; last: boolean }
  note: string | null
  action: ReactNode
  style: CSSProperties
  onPointerDown: (event: PointerEvent) => void
  onMove: (dir: Direction) => void
}) {
  const Icon = item.icon
  return (
    <div
      role="listitem"
      data-nav-row={item.id}
      onPointerDown={onPointerDown}
      className="flex select-none items-center gap-[var(--space-2)] rounded-[var(--radius-md)] bg-surface p-[var(--space-1)]"
      style={style}
    >
      {/* The one part of a row that owns a touch: everywhere else a swipe scrolls the page. */}
      <span data-nav-grip aria-hidden className="grid size-[28px] shrink-0 cursor-grab place-items-center text-[var(--text-tertiary)]" style={{ touchAction: "none" }}>
        <GripVertical size={14} />
      </span>
      <Icon size={17} className="shrink-0 text-[var(--text-secondary)]" aria-hidden />
      <span className="min-w-0 flex-1 text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
        {item.label}
        {note && <span className="ml-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{note}</span>}
      </span>
      <MoveButton label={`Move ${item.label} up in the ${list}`} dir="up" disabled={place.first} onClick={() => onMove("up")} />
      <MoveButton label={`Move ${item.label} down in the ${list}`} dir="down" disabled={place.last} onClick={() => onMove("down")} />
      {action}
    </div>
  )
}

/** One ordered list: drag a row by its grip, or move it with the buttons a keyboard reaches. */
function ReorderList({ name, items, onReorder, noteOf, actionOf }: {
  /** What the list is, as its controls name it. */
  name: string
  items: NavItem[]
  onReorder: (ids: string[]) => void
  noteOf?: (index: number) => string | null
  actionOf?: (item: NavItem) => ReactNode
}) {
  const move = (from: number, to: number) => onReorder(moved(items, from, to).map((item) => item.id))
  const { drag, listRef, liftPointerDown, reducedMotion } = useListDrag(move, DRAG)
  const keepFocus = useKeptFocus(listRef)
  const press = (from: number, dir: Direction) => {
    keepFocus(items[from].id, dir)
    move(from, dir === "up" ? from - 1 : from + 1)
  }

  return (
    <div ref={listRef} role="list" aria-label={name} className="flex flex-col gap-[var(--space-1)] py-[var(--space-2)]">
      {items.map((item, index) => (
        <ReorderRow
          key={item.id}
          list={name}
          item={item}
          place={{ first: index === 0, last: index === items.length - 1 }}
          note={noteOf?.(index) ?? null}
          action={actionOf?.(item)}
          style={liftStyle(drag, index, reducedMotion)}
          onPointerDown={(event) => liftPointerDown(event, index)}
          onMove={(dir) => press(index, dir)}
        />
      ))}
    </div>
  )
}

/** Puts a list back to the default order: its key leaves config.yaml. */
function ResetOrder({ name, shown, onReset }: { name: string; shown: boolean; onReset: () => void }) {
  if (!shown) return null
  return (
    <div className="flex justify-end pb-[var(--space-2)]">
      <Button variant="secondary" size="sm" aria-label={`Reset the ${name} to the default order`} onClick={onReset}>
        Use the default order
      </Button>
    </div>
  )
}

/** The bottom bar's list: what is pinned to it, with a way to take an item off and to add one. */
function BottomBarList({ pinned, available, stored, write }: {
  pinned: NavItem[]
  available: NavItem[]
  stored: string[] | undefined
  write: (ids: string[] | null) => void
}) {
  // What the bar holds now, as a list: the operator's own, or the default one spelled out.
  const barList = stored ?? pinned.map((item) => item.id)
  const options = [{ value: "", label: "Add to the bottom bar…", disabled: true }, ...available.map((item) => ({ value: item.id, label: item.label }))]
  return (
    <Section title="Phone bottom bar">
      <ReorderList
        name="bottom bar"
        items={pinned}
        onReorder={(ids) => write(reorderedList(barList, ids))}
        noteOf={(index) => (index < BOTTOM_BAR_PLACES ? null : "on More")}
        actionOf={(item) => (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${item.label} from the bottom bar`}
            disabled={pinned.length === 1}
            onClick={() => write(barList.filter((id) => id !== item.id))}
            className={ROW_BUTTON_CLASS}
          >
            <X size={16} aria-hidden />
          </Button>
        )}
      />
      {available.length > 0 && (
        <div className="pb-[var(--space-2)]">
          <SettingsSelect ariaLabel="Add to the bottom bar" value="" onChange={(id) => write([...barList.filter((other) => other !== id), id])} options={options} />
        </div>
      )}
      <ResetOrder name="bottom bar" shown={stored !== undefined} onReset={() => write(null)} />
      <WellHint>The first four are on the bar, and More is always the fifth place.</WellHint>
    </Section>
  )
}

/**
 * The order of the navigation: the desktop rail, the phone's bottom bar and its More screen. It writes `navigation:`
 * in config.yaml, so it is one order for every device.
 */
export function NavigationSection({ navigation, onChange }: {
  navigation: unknown
  onChange: (path: string[], value: unknown) => void
}) {
  const { data: features } = useFeatures()
  const { apps } = useApps()
  // Which pages there are depends on the gateway's switches, so there is nothing to order until they are read.
  if (!features) return null

  const order = navigationOrderOf(navigation)
  const { sidebarItems, pinnedItems, moreItems, items } = navigationFor(features.notesEnabled, features.calendarEnabled, order, appNavItems(apps))
  const write = (list: NavigationList, ids: string[] | null) => onChange(["navigation", list], ids)
  const pinned = orderable(pinnedItems)

  return (
    <>
      <Section title="Sidebar">
        <ReorderList name="sidebar" items={orderable(sidebarItems)} onReorder={(ids) => write("sidebar", reorderedList(order.sidebar, ids))} />
        <ResetOrder name="sidebar" shown={order.sidebar !== undefined} onReset={() => write("sidebar", null)} />
        <WellHint>The column of icons on a desktop.</WellHint>
      </Section>

      <BottomBarList
        pinned={pinned}
        available={orderable([CONSOLES_NAV_ITEM, ...items]).filter((item) => !pinned.includes(item))}
        stored={order.bottomBar}
        write={(ids) => write("bottomBar", ids)}
      />

      <Section title="More screen">
        <ReorderList name="More screen" items={orderable(moreItems)} onReorder={(ids) => write("more", reorderedList(order.more, ids))} />
        <ResetOrder name="More screen" shown={order.more !== undefined} onReset={() => write("more", null)} />
        <WellHint>Everything that is not on the phone&apos;s bottom bar. Settings stays beside Appearance while it is last.</WellHint>
      </Section>
    </>
  )
}
