// The marks beside what agents changed, and one notice for each agent with Show, Undo, Stop and close
// (contracts/screens.md, "What an agent changed").
import { useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type * as Y from "yjs"
import { useAgentEmoji } from "@/components/ui/agent-emoji"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { X } from "@/components/ui/icon"
import { raiseNotice } from "@/lib/notices"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { HUMAN_NOTES_KEY } from "../people"
import { letAgentBack, noteVersions, restoreVersion, stopAgent } from "./api"
import { did, markStyles } from "./marks"
import { outcomeLine, takeBack, versionTime, type Outcome } from "./undo-changes"
import { blockElement, useAgentChanges, type AgentChangesState, type WaitingChanges } from "./use-agent-changes"

/** What a change records for an agent whose name is not known. Nobody can be stopped by it. */
const UNNAMED = "An agent"

export interface AgentChangesProps {
  id: string
  doc: Y.Doc
  /** The reader, once the connection has said who they are. */
  account: string | undefined
  ready: boolean
  canEdit: boolean
  /** The agents stopped in this note. */
  stopped: readonly string[]
}

function useAgentLook() {
  const named = useEmployeeNamer()
  return { name: (agent: string) => (agent === UNNAMED ? agent : named(agent)), emoji: useAgentEmoji() }
}

interface Taking {
  step: number
  total: number
}

/** What has been asked of each agent's changes, and what came of it. */
function useUndo(id: string, state: AgentChangesState) {
  const client = useQueryClient()
  const [taking, setTaking] = useState<Record<string, Taking>>({})
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const busy = useRef(false)
  const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
  const undo = async ({ agent, changes }: WaitingChanges) => {
    // One at a time: each change is taken back from the note the one before it left.
    if (busy.current) return
    busy.current = true
    setOutcomes((was) => without(was, agent))
    const outcome = await takeBack(id, changes, (step, total) => setTaking((was) => ({ ...was, [agent]: { step, total } })))
    busy.current = false
    setTaking((was) => without(was, agent))
    setOutcomes((was) => ({ ...was, [agent]: outcome }))
    state.close(outcome.taken)
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  /** The way back where a change could not be taken back: the version from before it. */
  const restore = async (agent: string, version: string, at: string) => {
    if (busy.current) return
    busy.current = true
    try {
      const { changeId } = await restoreVersion(id, version)
      setOutcomes((was) => ({ ...was, [agent]: { taken: [], total: 0, notes: [], restored: { changeId, at } } }))
    } catch {
      raiseNotice({ key: "note-restore", level: "error", title: "The version was not restored. Try again." })
    }
    busy.current = false
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  const unrestore = async (agent: string, changeId: string) => {
    if (busy.current) return
    busy.current = true
    const outcome = await takeBack(id, [{ id: changeId }], () => {})
    busy.current = false
    setOutcomes((was) => ({ ...was, [agent]: { ...outcome, ofRestore: true } }))
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  return { taking, outcomes, undo, restore, unrestore, forget: (agent: string) => setOutcomes((was) => without(was, agent)), busy: Object.keys(taking).length > 0 }
}

function useStopping(id: string, name: (agent: string) => string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ agent, stop }: { agent: string; stop: boolean }) => (stop ? stopAgent(id, agent) : letAgentBack(id, agent)),
    onSettled: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }),
    onError: (_, { agent, stop }) => raiseNotice({ key: "note-stop", level: "error", title: `${name(agent)} was not ${stop ? "stopped" : "let back"}. Try again.` }),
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
    <section aria-label={label} data-note-agent-notice className="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-[var(--radius-md)] border border-[var(--separator)] bg-[var(--bg)] py-2 pl-3 pr-1 text-[length:var(--text-footnote)] text-[var(--text-primary)] shadow-[var(--shadow-overlay)]">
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
}

/** Brings the next changed line to the middle of the screen, and marks the lines again. */
function useShow({ id, state }: NoticeProps) {
  const next = useRef(0)
  return ({ changes, touched }: WaitingChanges) => {
    state.mark(changes.map((change) => change.id))
    const line = touched.lines[next.current++ % touched.lines.length]!
    blockElement(id, line)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }
}

function Actions(props: NoticeProps & { waiting: WaitingChanges }) {
  const { agent, waiting, undo, stopping, canEdit, stopped, look } = props
  const show = useShow(props)
  return (
    <span className="ml-auto flex items-center gap-1">
      {waiting.touched.lines.length > 0 && <Button variant="ghost" size="sm" onClick={() => show(waiting)}>Show</Button>}
      {canEdit && <Button variant="ghost" size="sm" disabled={undo.busy} onClick={() => void undo.undo(waiting)}>Undo</Button>}
      {canEdit && agent !== UNNAMED && (
        <Button variant="ghost" size="sm" disabled={stopping.isPending} aria-label={`${stopped ? "Let back" : "Stop"} ${look.name(agent)}`} onClick={() => stopping.mutate({ agent, stop: !stopped })}>
          {stopped ? "Let back" : "Stop"}
        </Button>
      )}
    </span>
  )
}

interface SaidProps {
  name: string
  taking: Taking | undefined
  outcome: Outcome | undefined
  waiting: WaitingChanges | undefined
}

function said({ name, taking, outcome, waiting }: SaidProps): string {
  if (taking) return `Taking back ${taking.step} of ${taking.total}…`
  if (outcome) return [outcomeLine(outcome), outcome.stopped?.why, ...outcome.notes].filter(Boolean).join(" ")
  return waiting ? `${name} ${did(waiting.touched)}` : ""
}

/** What can be done once nothing is being taken back. */
function Ways(props: NoticeProps) {
  const { id, agent, undo, canEdit, waiting } = props
  const outcome = undo.outcomes[agent]
  const restored = outcome?.restored?.changeId
  const version = outcome?.stopped?.version
  if (restored) return canEdit ? <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void undo.unrestore(agent, restored)}>Take back the restore</Button> : null
  return (
    <>
      {waiting && <Actions {...props} waiting={waiting} />}
      {canEdit && version && <Restore id={id} version={version} onRestore={(at) => void undo.restore(agent, version, at)} />}
    </>
  )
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
        {said({ name, taking, outcome: undo.outcomes[agent], waiting })}
        {stopped && " It is stopped in this note."}
      </span>
      {!taking && <Ways {...props} />}
    </Box>
  )
}

export function AgentChanges({ id, doc, account, ready, canEdit, stopped }: AgentChangesProps) {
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
      <div data-note-agent-notices className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex max-h-[60%] flex-col items-center gap-2 overflow-y-auto p-3">
        {shown.map((agent) => (
          <Notice key={agent} id={id} agent={agent} waiting={waitingOf(agent)} undo={undo} stopping={stopping} state={state} canEdit={canEdit} stopped={stopped.includes(agent)} look={look} />
        ))}
      </div>
    </>
  )
}
