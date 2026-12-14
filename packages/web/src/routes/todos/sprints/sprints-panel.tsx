import { useEffect, useRef, useState } from "react"
import { ChevronRight, Play, Trash2 } from "@/components/ui/icon"
import type { SprintWire } from "@/lib/sprint-api"
import { CompletePanel } from "./sprint-complete-panel"
import { CreateSprintForm } from "./sprint-create-form"
import { sprintDates, useDeleteSprint, useSprints, useStartSprint, sprintErrorMessage } from "./use-sprints"

/* The sprint planner: a panel of the board's tab that takes the board's body, with a way back to it. It creates
 * sprints, starts the next one, and completes the running one. Completing is the step with consequences, so it opens
 * its own step that says how many Todos are unfinished and asks where they go — the next planned sprint, a new one, or
 * out of any sprint — before anything closes. Deleting is offered for planned sprints only: a closed sprint is the
 * record of what shipped. Whether it is open, and the sprint it is completing, are the tab's (use-planner-state.ts). */

const SECTION_LABEL_CLASS =
  "px-1 pb-1.5 pt-4 text-[length:var(--text-caption1)] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
const ROW_BUTTON_CLASS =
  "focus-outline inline-flex h-[30px] flex-none items-center gap-1.5 rounded-full px-3 text-[12px] font-medium outline-none transition-colors disabled:opacity-50"
const QUIET_BUTTON_CLASS = `${ROW_BUTTON_CLASS} bg-[var(--fill-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]`
const ACCENT_BUTTON_CLASS = `${ROW_BUTTON_CLASS} bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-secondary)]`
const ERROR_CLASS = "rounded-[var(--radius-md)] p-[10px_13px] text-[length:var(--text-footnote)] text-[var(--system-red)]"
const QUIET_TEXT_CLASS = "px-1 py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"

export interface SprintsPanelProps {
  /** Back to the board. */
  onClose: () => void
  /** Scope the board to a sprint (and go back to it). */
  onShowOnBoard: (sprintId: string) => void
  /** The sprint whose complete step is showing, or null for the list. */
  completing: string | null
  onCompletingChange: (sprintId: string | null) => void
}

const TITLE_ID = "sprints-panel-title"

export function SprintsPanel({ onClose, onShowOnBoard, completing, onCompletingChange }: SprintsPanelProps) {
  const sprints = useSprints(true)
  const [error, setError] = useState<string | null>(null)
  const closeRef = useFocusOnOpen()

  const list = sprints.data ?? []
  const completingSprint = completing ? list.find((s) => s.id === completing) : undefined

  return (
    <section
      aria-labelledby={TITLE_ID}
      data-testid="sprints-panel"
      data-scrollable
      className="min-h-0 flex-1 overflow-y-auto px-[var(--space-3)] pb-[var(--hundredfold-scaffold-bottom)] md:px-[var(--space-10)] lg:pb-10"
    >
      <div className="grid max-w-[640px] gap-2 pt-1">
        <PlannerHeading closeRef={closeRef} onClose={onClose} />
        {error && <ErrorNote message={error} />}
        {completingSprint ? (
          <CompletePanel
            sprint={completingSprint}
            planned={list.filter((s) => s.status === "planned")}
            onCancel={() => onCompletingChange(null)}
            onDone={(nextId) => {
              onCompletingChange(null)
              if (nextId) onShowOnBoard(nextId)
            }}
            onError={setError}
          />
        ) : (
          <>
            <CreateSprintForm onError={setError} />
            <SprintsState query={sprints} />
            {sprints.isSuccess && (
              <SprintList
                sprints={list}
                onShow={onShowOnBoard}
                onComplete={(id) => { setError(null); onCompletingChange(id) }}
                onError={setError}
              />
            )}
          </>
        )}
      </div>
    </section>
  )
}

/** The panel's title row, in the board header's weight: the way back, then what this is. */
function PlannerHeading({ closeRef, onClose }: { closeRef: React.RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  return (
    <header className="grid gap-1 pt-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          ref={closeRef}
          type="button"
          data-testid="sprints-panel-close"
          aria-label="Back to the board"
          onClick={onClose}
          className={`${QUIET_BUTTON_CLASS} pl-2`}
        >
          <ChevronRight size={13} aria-hidden className="rotate-180" /> Board
        </button>
        <h2 id={TITLE_ID} className="truncate text-[length:var(--text-title3)] font-semibold text-[var(--text-primary)]">Sprints</h2>
      </div>
      <p className="px-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Group Todos into time-boxed sprints. One sprint runs at a time; completing it carries unfinished work forward.
      </p>
    </header>
  )
}

/** The way back takes focus as the panel opens, since the control that opened it went with the board's body; not when
 *  focus is on something still on screen (a composer in another pane, while a reload restores the panel). */
function useFocusOnOpen() {
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body && !active.closest("[hidden]") && active.isConnected) return
    ref.current?.focus({ preventScroll: true })
  }, [])
  return ref
}

/** Loading and failure lines for the registry query; nothing once it has loaded. */
function SprintsState({ query }: { query: ReturnType<typeof useSprints> }) {
  if (query.isLoading) return <div className={QUIET_TEXT_CLASS}>Loading sprints…</div>
  if (query.isError) return <ErrorNote message={sprintErrorMessage(query.error, "Couldn't load sprints")} />
  return null
}

function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" data-testid="sprints-error" className={ERROR_CLASS} style={{ background: "color-mix(in srgb, var(--system-red) 8%, transparent)" }}>
      {message}
    </div>
  )
}

/** Active, then planned (with Start and Delete), then the last few closed. */
function SprintList({ sprints, onShow, onComplete, onError }: {
  sprints: SprintWire[]
  onShow: (id: string) => void
  onComplete: (id: string) => void
  onError: (message: string | null) => void
}) {
  const active = sprints.find((s) => s.status === "active")
  const planned = sprints.filter((s) => s.status === "planned")
  const closed = sprints.filter((s) => s.status === "closed").slice(0, 6)
  if (sprints.length === 0) return <div className={QUIET_TEXT_CLASS}>No sprints yet. Name the first one above.</div>
  return (
    <>
      {active && (
        <section>
          <div className={SECTION_LABEL_CLASS}>Active</div>
          <SprintRow sprint={active} onShow={onShow}>
            <button type="button" data-testid={`sprint-complete-${active.id}`} className={ACCENT_BUTTON_CLASS} onClick={() => onComplete(active.id)}>
              Complete…
            </button>
          </SprintRow>
        </section>
      )}
      {planned.length > 0 && (
        <section>
          <div className={SECTION_LABEL_CLASS}>Planned</div>
          {planned.map((sprint) => (
            <SprintRow key={sprint.id} sprint={sprint} onShow={onShow}>
              <PlannedActions sprint={sprint} running={active} onError={onError} />
            </SprintRow>
          ))}
        </section>
      )}
      {closed.length > 0 && (
        <section>
          <div className={SECTION_LABEL_CLASS}>Closed</div>
          {closed.map((sprint) => <SprintRow key={sprint.id} sprint={sprint} onShow={onShow} />)}
        </section>
      )}
    </>
  )
}

function PlannedActions({ sprint, running, onError }: {
  sprint: SprintWire
  running: SprintWire | undefined
  onError: (message: string | null) => void
}) {
  const start = useStartSprint()
  const remove = useDeleteSprint()
  const fail = (fallback: string) => (err: unknown) => onError(sprintErrorMessage(err, fallback))
  return (
    <>
      <button
        type="button"
        data-testid={`sprint-start-${sprint.id}`}
        className={QUIET_BUTTON_CLASS}
        disabled={!!running || start.isPending}
        title={running ? `Complete "${running.name}" first` : "Start this sprint"}
        onClick={() => { onError(null); start.mutate(sprint.id, { onError: fail("Couldn't start the sprint") }) }}
      >
        <Play size={11} aria-hidden /> Start
      </button>
      <button
        type="button"
        aria-label={`Delete ${sprint.name}`}
        data-testid={`sprint-delete-${sprint.id}`}
        className={`${ROW_BUTTON_CLASS} px-2 text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)] hover:text-[var(--system-red)]`}
        disabled={remove.isPending}
        onClick={() => { onError(null); remove.mutate(sprint.id, { onError: fail("Couldn't delete the sprint") }) }}
      >
        <Trash2 size={13} aria-hidden />
      </button>
    </>
  )
}

function SprintRow({ sprint, onShow, children }: { sprint: SprintWire; onShow: (id: string) => void; children?: React.ReactNode }) {
  const detail = [sprintDates(sprint), sprint.goal].filter(Boolean).join(" · ")
  const counts = sprint.status === "closed" ? `${sprint.total - sprint.open} done` : `${sprint.open} open`
  return (
    <div className="flex items-center gap-3 rounded-[var(--radius-lg)] px-1 py-2" data-testid={`sprint-row-${sprint.id}`}>
      <button
        type="button"
        onClick={() => onShow(sprint.id)}
        className="focus-outline min-w-0 flex-1 rounded-[10px] text-left outline-none"
        title="Show this sprint on the board"
      >
        <div className="flex items-center gap-2">
          <span className="truncate text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">{sprint.name}</span>
          <span className="flex-none text-[12px] tabular-nums text-[var(--text-tertiary)]">
            {counts}{sprint.total > 0 && ` · ${sprint.total} total`}
          </span>
        </div>
        {detail && <div className="truncate text-[12px] text-[var(--text-tertiary)]">{detail}</div>}
      </button>
      {children}
    </div>
  )
}
