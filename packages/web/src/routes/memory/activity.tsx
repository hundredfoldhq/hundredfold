/* The Activity section: its filters and the lines, day by day. A refused request is listed, never its text. */
import { useCallback, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Archive, ArchiveRestore, ArrowRightLeft, ChevronDown, CircleAlert, Lock, Pencil, Pin, PinOff, Plus, Trash2, type IconComponent } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ApiError } from "@/lib/api"
import type { MemoryActivityAction, MemoryLineWire } from "@/lib/memory-api"
import { ChoiceButtons, type Choice } from "./choice-list"
import { EmptyState, LoadingRows, More } from "./entry-list"
import { chatAddress } from "./entry-view"
import { ACTION_WORD, activityWhy, activityWords, actorName, byDay, clockTime, type NameStore } from "./history"
import { Sheet } from "./sheet"
import { StoresUnread } from "./stores-unread"
import { useSeenActors, type Activity } from "./use-activity"
import type { ActivityFilters } from "./use-memory-address"

const ICONS: Record<MemoryActivityAction, IconComponent> = {
  refused: CircleAlert, write: Plus, deposit: Lock, edit: Pencil, archive: Archive, restore: ArchiveRestore, move: ArrowRightLeft,
  delete: Trash2, pin: Pin, unpin: PinOff, adopt: Plus,
}

/** The value of "any" in a filter's choices: no action or actor is this. */
const ANY = "any"

function Filter({ label, value, choices, phone, onPick }: { label: string; value: string; choices: Choice[]; phone: boolean; onPick: (value: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const said = choices.find((choice) => choice.value === value)?.label ?? value
  const panel = <ChoiceButtons label={label} choices={choices} selected={value} onPick={(next) => { setOpen(false); onPick(next === ANY ? null : next) }} />
  const chip = (
    <button
      type="button" className={`mem-chip ${phone ? "mem-chip--touch" : ""} ${value !== ANY ? "is-set" : ""}`}
      // Beside a popover the trigger opens it; a phone's sheet is opened from here.
      {...(phone ? { onClick: () => setOpen(true), "aria-haspopup": "dialog" as const } : {})}
    >
      <span className="mem-chip__k">{label}</span>
      <span className="mem-chip__v">{said}</span>
      <ChevronDown size={12} aria-hidden />
    </button>
  )
  if (phone) return <>{chip}{open && <Sheet title={label} onClose={() => setOpen(false)}>{panel}</Sheet>}</>
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{chip}</PopoverTrigger>
      <PopoverContent aria-label={`${label} filter`} sideOffset={6} className="mem-pop">{panel}</PopoverContent>
    </Popover>
  )
}

export interface ActivityViewProps {
  activity: Activity
  filters: ActivityFilters
  onFilter: (patch: Partial<ActivityFilters>) => void
  onShowAllStores: (() => void) | null
  name: NameStore
  unread: "loading" | "failed" | null
  onRetryStores: () => void
  retryingStores: boolean
  member: boolean
  phone: boolean
  open: string | null
  onOpen: (id: string) => void
  /** Entries this page has deleted, whatever lines are loaded. */
  deleted: ReadonlySet<string>
}

export function ActivityFilterBar({ activity, filters, onFilter, phone }: ActivityViewProps) {
  const actors = useSeenActors(activity.lines)
  const refusedOnly = filters.action === "refused"
  const actions: Choice[] = [{ value: ANY, label: "Any" }, ...Object.entries(ACTION_WORD).map(([value, label]) => ({ value, label }))]
  const who: Choice[] = [{ value: ANY, label: "Anyone" }, ...[...actors].map(([value, label]) => ({ value, label }))]
  if (filters.actor && !actors.has(filters.actor)) who.push({ value: filters.actor, label: filters.actor })
  return (
    <div className="mem-tools mem-tools--act" role="group" aria-label="Activity filters">
      <div className="mem-seg" role="group" aria-label="Show">
        <button type="button" aria-pressed={!refusedOnly} onClick={() => onFilter({ action: null })}>All</button>
        <button type="button" aria-pressed={refusedOnly} onClick={() => onFilter({ action: "refused" })}>Refused</button>
      </div>
      <Filter label="Action" value={filters.action ?? ANY} choices={actions} phone={phone} onPick={(action) => onFilter({ action })} />
      <Filter label="Who" value={filters.actor ?? ANY} choices={who} phone={phone} onPick={(actor) => onFilter({ actor })} />
      <span className="mem-hint">Refused text is never recorded.</span>
    </div>
  )
}

type LineProps = { line: MemoryLineWire; gone: ReadonlySet<string> } & Pick<ActivityViewProps, "name" | "member" | "open" | "onOpen">

/** The entries known to be deleted: here, or by a line seen saying so, which stays known under a filter that hides it. */
function useDeleted(lines: readonly MemoryLineWire[], here: ReadonlySet<string>): ReadonlySet<string> {
  const [seen] = useState(() => new Set<string>())
  for (const { action, entryId } of lines) if (action === "delete" && entryId) seen.add(entryId)
  return new Set([...seen, ...here])
}

/** Where a line leads: its Todo, its session and its entry, each as far as there is one to tell of. */
function LineLinks({ line, member, open, onOpen, gone }: Omit<LineProps, "name">) {
  // A deleted entry has nothing left to open.
  const entry = line.entryId && !gone.has(line.entryId) ? line.entryId : null
  if (!line.todoId && !line.sessionId && !entry) return null
  return (
    <p className="mem-act__w">
      {line.todoId && <Link className="mem-go" to={`/todos/${line.todoId}`}>{line.todoId}</Link>}
      {line.sessionId && <Link className="mem-go" to={chatAddress(line.sessionId, member)}>Session</Link>}
      {entry && <button type="button" className="mem-go" data-opens={entry} aria-current={entry === open || undefined} onClick={() => onOpen(entry)}>Open entry</button>}
    </p>
  )
}

function Line({ line, name, member, open, onOpen, gone }: LineProps) {
  const Icon = ICONS[line.action]
  const why = activityWhy(line, name)
  return (
    <li className="mem-act" data-action={line.action}>
      <span className="mem-act__ic"><Icon size={16} aria-hidden /></span>
      <div className="mem-act__b">
        <p className="mem-act__t">
          {line.action === "refused" && <><span className="mem-refused">Refused</span>{" "}</>}
          <strong>{actorName(line)}</strong> {activityWords(line, name)}
        </p>
        {why && <p className="mem-act__y">{why}</p>}
        <LineLinks line={line} member={member} open={open} onOpen={onOpen} gone={gone} />
      </div>
      <time className="mem-act__at" dateTime={line.at}>{clockTime(line.at)}</time>
    </li>
  )
}

function Unread({ activity, onShowAllStores }: ActivityViewProps) {
  if (activity.error instanceof ApiError && activity.error.code === "store_not_available" && onShowAllStores) {
    return (
      <EmptyState title="That store is not available to you" action={<Button variant="secondary" onClick={onShowAllStores}>Show all stores</Button>}>
        It may have been closed to you, or it may not exist.
      </EmptyState>
    )
  }
  const retry = (
    <Button variant="secondary" aria-disabled={activity.retrying || undefined} onClick={() => { if (!activity.retrying) activity.retry() }}>
      {activity.retrying ? "Trying again…" : "Try again"}
    </Button>
  )
  return <EmptyState title="Activity could not be read" action={retry}>The gateway did not answer. It may be restarting.</EmptyState>
}

function Nothing({ filters, onFilter }: ActivityViewProps) {
  if (filters.action || filters.actor) {
    return (
      <EmptyState icon="search" title="No activity matches" action={<Button variant="secondary" onClick={() => onFilter({ action: null, actor: null })}>Clear all</Button>}>
        Nothing that has happened matches these filters.
      </EmptyState>
    )
  }
  return <EmptyState title="Nothing has happened yet">Writes, changes and refused requests are listed here.</EmptyState>
}

export function ActivityLines(props: ActivityViewProps) {
  const { activity } = props
  const box = useRef<HTMLDivElement>(null)
  const gone = useDeleted(activity.lines, props.deleted)
  const arrived = useCallback((first: number) => {
    const row = box.current?.querySelectorAll<HTMLElement>(".mem-act")[first]
    if (row) row.tabIndex = -1
    return row
  }, [])
  if (activity.lines.length === 0) {
    if (activity.error) return <Unread {...props} />
    return activity.isPending ? <LoadingRows label="Loading activity…" /> : <Nothing {...props} />
  }
  return (
    <div ref={box}>
      {props.unread === "failed" && <StoresUnread retrying={props.retryingStores} onRetry={props.onRetryStores} />}
      {byDay(activity.lines).map(({ day, lines }) => (
        <section key={day} aria-label={day}>
          <h2 className="mem-day">{day}</h2>
          <ol className="mem-acts">{lines.map((line) => <Line key={line.id} {...props} line={line} gone={gone} />)}</ol>
        </section>
      ))}
      <More {...activity} total={null} shown={activity.lines.length} arrived={arrived} />
    </div>
  )
}
