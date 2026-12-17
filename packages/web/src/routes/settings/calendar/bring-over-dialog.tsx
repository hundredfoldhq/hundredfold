import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { bringOver, previewBringOver, type BringOverAnswer, type BringOverWire } from "@/lib/calendar-api"
import { CalendarDialog, EditorError } from "@/routes/calendar/editors/calendar-dialog"
import { isPhone } from "./is-phone"

/** What each table that moves is called, and how many of it, in the order a person thinks of them. */
const WHAT: ReadonlyArray<readonly [table: string, one: string, many: string]> = [
  ["calendar_busy_blocks", "busy time or day off", "busy times and days off"],
  ["calendar_day_overrides", "changed day", "changed days"],
  ["calendar_schedules", "set of working hours", "sets of working hours"],
  ["calendar_work_blocks", "block you placed or worked on", "blocks you placed or worked on"],
  ["calendar_series", "repeating Todo", "repeating Todos"],
  ["calendar_connections", "Google account", "Google accounts"],
]

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">{title}</h3>
      {children}
    </div>
  )
}

const Lines = ({ items }: { items: string[] }) => (
  <ul className="flex list-disc flex-col gap-0.5 pl-[var(--space-4)] text-[length:var(--text-footnote)] text-[var(--text-primary)]">
    {items.map((item) => <li key={item}>{item}</li>)}
  </ul>
)

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{children}</p>
)

function movesOf(plan: BringOverWire): string[] {
  const lines = WHAT.flatMap(([table, one, many]) => (plan.moves[table] ? [plural(plan.moves[table]!, one, many)] : []))
  const events = (plan.moves.calendar_external_events ?? 0)
  return events > 0 ? [...lines, plural(events, "event read from Google, which goes with it", "events read from Google, which go with it")] : lines
}

/** The words, said once: what becomes private, and to whom it still reads. */
function Words({ plan }: { plan: BringOverWire }) {
  if (plan.privateWords === 0 && plan.replacedReasons === 0) return null
  return (
    <Group title="Private words">
      {plan.privateWords > 0 && (
        <Note>
          {`${plural(plan.privateWords, "title or note", "titles and notes")} you typed, and the reasons of changed days, become private words, under your personal board. You read them as you typed them; everyone else, employees included, reads "Busy". The times become visible as busy time.`}
        </Note>
      )}
      {plan.replacedReasons > 0 && (
        <Note>{`${plural(plan.replacedReasons, "block you placed has a reason", "blocks you placed have reasons")} you typed. ${plan.replacedReasons === 1 ? "It is" : "They are"} lost when the ${plan.replacedReasons === 1 ? "block moves" : "blocks move"}, and replaced by a sentence of the calendar's own. Copy anything you want to keep first.`}</Note>
      )}
    </Group>
  )
}

/** What others can read of what moves, which cannot be hidden: it is named so that nothing is learned by being shown it later. */
function Named({ plan }: { plan: BringOverWire }) {
  const { schedules, file } = plan.named
  if (schedules.length === 0 && !file) return null
  return (
    <Group title="Others will be able to read">
      {schedules.length > 0 && (
        <>
          <Lines items={schedules} />
          <Note>The names of working hours cannot be hidden: the planner's reasons say them.</Note>
        </>
      )}
      {file && (
        <>
          <Note>{file.replaces ? "This is the calendar file, which replaces the Operator's. It is not private words:" : "This is the other calendar's file, shown here to copy from. The Operator's stays as it is:"}</Note>
          <pre className="max-h-40 overflow-auto rounded-[var(--radius-sm)] bg-[var(--fill-quaternary)] p-2 text-[length:var(--text-caption1)] whitespace-pre-wrap" tabIndex={0} aria-label="The calendar file" data-testid="bring-over-file">{file.text}</pre>
        </>
      )}
    </Group>
  )
}

function Zones({ plan }: { plan: BringOverWire }) {
  if (!plan.zones.differ) return null
  const { workHours, changedDays, repeats } = plan.keepsClockTime
  const kept = [
    ...(workHours.length > 0 ? [`Working hours with no zone of their own: ${workHours.join(", ")}`] : []),
    ...(changedDays > 0 ? [plural(changedDays, "changed day", "changed days")] : []),
    ...(repeats > 0 ? [plural(repeats, "repeating time", "repeating times")] : []),
  ]
  return (
    <Group title="Different time zones">
      <Note>{`This calendar is in ${plan.zones.from} and the Operator's is in ${plan.zones.to}. Whole days keep their dates. These keep their clock time, which is then another moment:`}</Note>
      {kept.length > 0 ? <Lines items={kept} /> : <Note>Nothing that moves depends on it.</Note>}
    </Group>
  )
}

/** What is said where nothing of the calendar's own rows moves. */
function nothingOf(plan: BringOverWire): string {
  if (plan.closesOnly) return "Nothing is carried. This calendar is only turned off; what keeps it on is listed below, and stays."
  return plan.named.file ? "Only the calendar file, shown below." : "Nothing."
}

/** Everything the button will do, and what it leaves, in the words of the plan it was worked out from. */
export function BringOverPlan({ plan }: { plan: BringOverWire }) {
  const moves = movesOf(plan)
  return (
    <div className="flex max-h-[60vh] flex-col gap-[var(--space-3)] overflow-y-auto pr-1" role="region" aria-label="What bringing over will do" tabIndex={0} data-testid="bring-over-plan">
      <Group title="Moves to the Operator's calendar">
        {moves.length > 0 ? <Lines items={moves} /> : <Note>{nothingOf(plan)}</Note>}
      </Group>
      <Words plan={plan} />
      <Named plan={plan} />
      <Zones plan={plan} />
      {plan.turnsOnOperator && <Note>{`The Operator's calendar is off, so it is turned on${plan.takesZone ? `, in this calendar's zone (${plan.zones.from})` : `, in its own zone (${plan.zones.to})`}.`}</Note>}
      <Group title="Stays where it is">
        <Lines items={plan.left.map((item) => `${item.what}: ${item.why}`)} />
      </Group>
      <Note>Afterwards this calendar is turned off and empty. It comes back, empty, if you ever stop having the choice.</Note>
    </div>
  )
}

const SAYS: Partial<Record<BringOverAnswer["kind"], string>> = {
  changed: "What would be done changed while you read it. Read it again below, then press the button.",
  nothing: "Nothing is left to carry, and that calendar is already turned off. What keeps it listed stays where it is.",
}

interface DialogProps {
  onClose: () => void
  /** What was read of either calendar is out of date, though the dialog may stay open for what is left. */
  onMoved: () => void
}

/** What is shown, and the button that does it. What could not be moved keeps the dialog open, over what is left to do. */
function useBringOver({ onClose, onMoved }: DialogProps) {
  const [shown, setShown] = useState<BringOverAnswer | null>(null)
  const [unfinished, setUnfinished] = useState<string[]>([])
  const read = useQuery({ queryKey: ["bring-over-preview"], queryFn: previewBringOver, gcTime: 0, staleTime: 0, retry: false })
  const move = useMutation({
    mutationFn: (fingerprint: string) => bringOver(fingerprint),
    onSuccess: async (next) => {
      if (next.kind !== "moved") return setShown(next)
      onMoved()
      if (next.unfinished.length === 0) return onClose()
      setUnfinished(next.unfinished)
      setShown(null)
      // The button does what is read, and what is left is not what was read before it.
      await read.refetch()
    },
  })
  const answer = shown ?? read.data ?? null
  const failed = [read.error, move.error].find((error) => error instanceof Error)
  const ready = answer !== null && answer.kind !== "nothing" && !move.isPending && !read.isFetching
  return { answer, unfinished, failed: failed?.message ?? null, reading: read.isPending, ready, press: () => answer && move.mutate(answer.preview.fingerprint) }
}

const Unfinished = ({ what }: { what: string[] }) => (
  <EditorError>{`Everything else has moved, but the ${what.join(" and the ")} could not be moved and is still where it was. Press Bring over again to finish. If that fails too, the gateway cannot write to its calendar folder.`}</EditorError>
)

/**
 * Bring over (call C80): what was typed on the operator account's other calendar, moved to the Operator's after this says exactly
 * what it will do. The button sends the fingerprint of what is shown, so what is done is what was read.
 */
export function BringOverDialog(props: DialogProps) {
  const { answer, unfinished, failed, reading, ready, press } = useBringOver(props)
  const partly = unfinished.length > 0
  return (
    <CalendarDialog title="Bring over what you typed on your other calendar" sheet={isPhone()} onClose={props.onClose}>
      <p className="text-[13px] text-[var(--text-secondary)]">This moves what you typed on your own calendar to the Operator's, once. Nothing moves until you press the button.</p>
      {partly && <Unfinished what={unfinished} />}
      {reading && <Note>Reading what it would do…</Note>}
      {answer && SAYS[answer.kind] && <Note>{SAYS[answer.kind]!}</Note>}
      {answer && <BringOverPlan plan={answer.preview} />}
      <EditorError>{failed}</EditorError>
      <div className="flex justify-end gap-2 max-[700px]:flex-col-reverse">
        <Button variant="secondary" onClick={props.onClose} className="max-[700px]:w-full">{partly ? "Finish later" : "Cancel"}</Button>
        <Button disabled={!ready} onClick={press} className="max-[700px]:w-full">Bring over</Button>
      </div>
    </CalendarDialog>
  )
}
