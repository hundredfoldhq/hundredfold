// The marks beside what agents changed, and one notice for each agent with Show, Undo, Stop and close
// (contracts/screens.md, "What an agent changed").
import { useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type * as Y from "yjs"
import type { CanvasControls } from "@/lib/notes-editor/canvas"
import { useAgentEmoji } from "@/components/ui/agent-emoji"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { X } from "@/components/ui/icon"
import { ApiError } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { HUMAN_NOTES_KEY } from "../people"
import { letAgentBack, noteVersions, restoreVersion, stopAgent } from "./api"
import { did, markStyles, stopKey, stopWords, UNNAMED } from "./marks"
import { outcomeLine, takeBack, versionTime, type Outcome } from "./undo-changes"
import { blockElement, useAgentChanges, type AgentChangesState, type WaitingChanges } from "./use-agent-changes"

export interface AgentChangesProps {
  id: string
  doc: Y.Doc
  /** The reader, once the connection has said who they are. */
  account: string | undefined
  ready: boolean
  canEdit: boolean
  /** The agents stopped in this note. */
  stopped: readonly string[]
  /** On the canvas the notices are at the top, clear of its bar. */
  onCanvas?: boolean
  canvas?: CanvasControls
}

function useAgentLook() {
  const named = useEmployeeNamer()
  return { name: (agent: string) => (agent === UNNAMED ? agent : named(agent)), emoji: useAgentEmoji() }
}

interface Taking {
  step: number
  total: number
}

/** What came of the last thing asked, and the agent's changes that were known then. */
type Held = Outcome & { had: readonly string[] }

/** True where the agent has saved since: that is told of in the outcome's place, and can be acted on. */
const since = (outcome: Held, waiting: WaitingChanges | undefined): boolean =>
  !!waiting?.changes.some((change) => !outcome.had.includes(change.id))

const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))

/** What has been asked of each agent's changes, and what came of it. */
function useUndo(id: string, state: AgentChangesState) {
  const client = useQueryClient()
  const [taking, setTaking] = useState<Record<string, Taking>>({})
  const [outcomes, setOutcomes] = useState<Record<string, Held>>({})
  const [busy, setBusy] = useState(false)
  const held = useRef(false)
  // One at a time: each is done to the note the one before it left.
  const alone = async (work: () => Promise<void>) => {
    if (held.current) return
    held.current = true
    setBusy(true)
    await work()
    held.current = false
    setBusy(false)
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  const keep = (agent: string, outcome: Outcome, had: readonly string[] = state.known(agent)) => setOutcomes((was) => ({ ...was, [agent]: { ...outcome, had } }))
  const undo = ({ agent, changes }: WaitingChanges) => alone(async () => {
    // A restore that can still be taken back stays so.
    const restored = outcomes[agent]?.restored
    const outcome = await takeBack(id, changes, (step, total) => setTaking((was) => ({ ...was, [agent]: { step, total } })))
    setTaking((was) => without(was, agent))
    keep(agent, { ...outcome, restored })
    state.close(outcome.taken)
  })
  /** The way back where a change could not be taken back: the version from before it. */
  const restore = (agent: string, version: string, at: string) => alone(async () => {
    try {
      const { changeId } = await restoreVersion(id, version)
      keep(agent, { taken: [], total: 0, notes: [], restored: { changeId, at } })
    } catch (error) {
      // A refusal with a code says itself what became of the version. Anything else may pass.
      const said = error instanceof ApiError && error.code ? error.message : "The version was not restored. Try again."
      raiseNotice({ key: "note-restore", level: "error", title: said })
    }
  })
  const unrestore = (agent: string) => alone(async () => {
    const restored = outcomes[agent]?.restored
    if (!restored?.changeId) return
    const outcome = await takeBack(id, [{ id: restored.changeId }], () => {})
    // Refused for good, with a version to go back to, that is offered instead. A failed one can be tried again, and what
    // the agent has saved meanwhile is still to be told of.
    const again = outcome.stopped && !outcome.stopped.version
    keep(agent, { ...outcome, ofRestore: true, restored: again ? restored : undefined }, again ? outcomes[agent]!.had : undefined)
  })
  return { taking, outcomes, undo, restore, unrestore, forget: (agent: string) => setOutcomes((was) => without(was, agent)), busy }
}

function useStopping(id: string, name: (agent: string) => string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ agent, stop }: { agent: string; stop: boolean }) => (stop ? stopAgent(id, agent) : letAgentBack(id, agent)),
    onSettled: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }),
    onError: (_, { agent, stop }) => raiseNotice({ key: "note-stop", level: "error", title: `${stop ? stopWords(agent, name).stop : stopWords(agent, name).letBack}: that did not work. Try again.` }),
  })
}

interface RestoreProps {
  id: string
  version: string
  onRestore(at: string): void
}

/** Going back to an earlier version takes everybody's later changes with it, so it says so and is asked about first. */
function Restore({ id, version, onRestore }: RestoreProps) {
  const [asking, setAsking] = useState(false)
  const listed = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id, "versions"], queryFn: () => noteVersions(id), gcTime: 0 })
  const at = listed.data?.versions.find((one) => one.id === version)?.at
  // Without its time the reader cannot be told what would go.
  if (!at) return null
  return (
    <>
      <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setAsking(true)}>Restore the version from before it…</Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogTitle>Restore the note as it was at {versionTime(at)}?</DialogTitle>
          <p className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            Everything written since {versionTime(at)}, by everybody, is taken out of the note. You can take the restore back from the notice.
          </p>
          <DialogFooter>
            <Button autoFocus variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="secondary" onClick={() => { setAsking(false); onRestore(at) }}>Restore</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Box({ label, emoji, onClose, children }: { label: string; emoji: string; onClose?: () => void; children: ReactNode }) {
  return (
    <section aria-label={label} data-note-agent-notice className="pointer-events-auto flex w-full max-w-xl items-start gap-2 rounded-[var(--radius-md)] border border-[var(--separator)] bg-[var(--bg)] py-2 pl-3 pr-1 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      <span aria-hidden className="flex h-8 shrink-0 items-center text-[length:var(--text-body)]">{emoji}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
      {onClose && (
        <Button variant="ghost" size="icon-sm" aria-label="Close" className="shrink-0 text-[var(--text-tertiary)]" onClick={onClose}><X size={16} aria-hidden /></Button>
      )}
    </section>
  )
}

interface NoticeProps {
  id: string
  agent: string
  /** Absent once every change has been taken back. */
  waiting: WaitingChanges | undefined
  undo: ReturnType<typeof useUndo>
  stopping: ReturnType<typeof useStopping>
  state: AgentChangesState
  canEdit: boolean
  stopped: boolean
  look: ReturnType<typeof useAgentLook>
  /** The canvas the note is shown as, once it is drawn. */
  canvas: CanvasControls | undefined
}

/** Brings the next changed line to the middle of the screen, and marks the lines again. */
function useShow({ id, state, canvas }: NoticeProps) {
  const next = useRef(0)
  return ({ changes, touched }: WaitingChanges) => {
    state.mark(changes.map((change) => change.id))
    const line = touched.lines[next.current++ % touched.lines.length]!
    // A canvas does not scroll: its view is moved.
    if (canvas) canvas.show(line)
    else blockElement(id, line)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }
}

/** Stop, or let back. For an unnamed agent the button says that it is every such agent. */
function Stop({ agent, stopping, stopped, look }: NoticeProps) {
  const key = stopKey(agent)
  const words = stopWords(key, look.name)
  const said = stopped ? words.letBack : words.stop
  const short = stopped ? "Let back" : "Stop"
  return (
    <Button variant="ghost" size="sm" disabled={stopping.isPending} aria-label={said} onClick={() => stopping.mutate({ agent: key, stop: !stopped })}>
      {agent === UNNAMED ? said : short}
    </Button>
  )
}

function Actions(props: NoticeProps & { waiting: WaitingChanges }) {
  const { waiting, undo, canEdit } = props
  const show = useShow(props)
  return (
    <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
      {waiting.touched.lines.length > 0 && <Button variant="ghost" size="sm" onClick={() => show(waiting)}>Show</Button>}
      {canEdit && <Button variant="ghost" size="sm" disabled={undo.busy} onClick={() => void undo.undo(waiting)}>Undo</Button>}
      {canEdit && <Stop {...props} />}
    </span>
  )
}

interface SaidProps {
  name: string
  taking: Taking | undefined
  outcome: Held | undefined
  waiting: WaitingChanges | undefined
}

function said({ name, taking, outcome, waiting }: SaidProps): string {
  if (taking) return `Taking back ${taking.step} of ${taking.total}…`
  const came = outcome && [outcomeLine(outcome), outcome.stopped?.why, ...outcome.notes].filter(Boolean).join(" ")
  const doing = waiting ? `${name} ${did(waiting.touched)}` : ""
  if (!outcome || !since(outcome, waiting)) return came ?? doing
  // A take-back of a restore that failed is said as well: it is still on offer.
  return outcome.ofRestore && outcome.stopped ? `${doing}. ${came}` : doing
}

/** The two ways back beside Undo: to the version from before a refused change, and from that restore again. */
function Back({ id, agent, undo, canEdit, waiting }: NoticeProps) {
  const outcome = undo.outcomes[agent]
  if (!canEdit || !outcome) return null
  const version = since(outcome, waiting) ? null : outcome.stopped?.version
  // Both can stand: a save made after a restore may be one that only a version takes back.
  return (
    <>
      {outcome.restored?.changeId && <Button variant="ghost" size="sm" className="ml-auto" disabled={undo.busy} onClick={() => void undo.unrestore(agent)}>Take back the restore</Button>}
      {version && <Restore id={id} version={version} onRestore={(at) => void undo.restore(agent, version, at)} />}
    </>
  )
}

/** What can be done once nothing is being taken back. */
function Ways(props: NoticeProps) {
  const { agent, undo, waiting } = props
  const outcome = undo.outcomes[agent]
  // After a restore there is nothing to act on until the agent saves again.
  const acting = waiting && (!outcome?.restored || since(outcome, waiting))
  return (
    <>
      {acting && <Actions {...props} waiting={waiting} />}
      <Back {...props} />
    </>
  )
}

/** The notice's words, and after them that a stop holds. */
function withStop(text: string, stop: string | undefined): string {
  if (!stop) return text
  return `${text}${text.endsWith(".") ? "" : "."} ${stop}`
}

function Notice(props: NoticeProps) {
  const { agent, waiting, undo, state, stopped, look } = props
  const taking = undo.taking[agent]
  const name = look.name(agent)
  const close = () => {
    undo.forget(agent)
    if (waiting) state.close(waiting.changes.map((change) => change.id))
  }
  return (
    <Box label={`Changes by ${name}`} emoji={look.emoji(agent)} onClose={taking ? undefined : close}>
      <span className="min-w-0">
        {withStop(said({ name, taking, outcome: undo.outcomes[agent], waiting }), stopped ? stopWords(stopKey(agent), look.name).stopped : undefined)}
      </span>
      {!taking && <Ways {...props} />}
    </Box>
  )
}

export function AgentChanges({ id, doc, account, ready, canEdit, stopped, onCanvas, canvas }: AgentChangesProps) {
  const state = useAgentChanges(id, doc, account, ready)
  const look = useAgentLook()
  const undo = useUndo(id, state)
  const stopping = useStopping(id, look.name)
  const shown = [...new Set([...state.agents.map((one) => one.agent), ...Object.keys(undo.outcomes), ...Object.keys(undo.taking)])]
  const waitingOf = (agent: string) => state.agents.find((one) => one.agent === agent)
  const spoken = shown.map((agent) => said({ name: look.name(agent), taking: undo.taking[agent], outcome: undo.outcomes[agent], waiting: waitingOf(agent) })).join(". ")
  return (
    <>
      {/* There before there is anything to say: a screen reader does not read out a region that arrives with its words. */}
      <p data-note-agent-said aria-live="polite" className="sr-only">{spoken}</p>
      <style>{markStyles(id, state.order, state.agents.map((one) => ({ ids: one.marked, emoji: look.emoji(one.agent) })))}</style>
      {/* Under the words, never over them: what is typed at the end of a note stays in sight. The canvas scrolls nowhere,
          so there they lie over its top. */}
      <div data-note-agent-notices className={`${onCanvas ? "pointer-events-none absolute inset-x-0 top-0 z-20" : "shrink-0"} flex max-h-[40%] flex-col items-center gap-2 overflow-y-auto p-3 empty:hidden`}>
        {shown.map((agent) => (
          <Notice key={agent} id={id} agent={agent} waiting={waitingOf(agent)} undo={undo} stopping={stopping} state={state} canvas={canvas} canEdit={canEdit} stopped={stopped.includes(stopKey(agent))} look={look} />
        ))}
      </div>
    </>
  )
}
