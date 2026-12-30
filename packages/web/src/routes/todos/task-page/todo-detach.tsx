import { createContext, useCallback, useContext, useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronRight } from "@/components/ui/icon"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from "@/components/ui/dialog-actions"
import type { Employee } from "@/lib/api"
import { pendingWork } from "@/components/chat/pending-work"
import { isSessionWaiting } from "@/lib/session-waiting"
import type { DetachedRootWire, SessionTreeNodeWire } from "@/lib/session-tree-api"
import { TodoDetachError, detachTodoSession, reattachTodoSession } from "@/lib/todo-session-detach-api"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { displayNameOf, formatRelativeTime } from "../util"
import { useViewer } from "../attribution"
import { InlineMessage } from "@/components/ui/inline-message"

/**
 * Detaching a session from a Todo, and taking it back.
 *
 * One controller for the tree row, the Detached group and the rail's "held by"
 * line, so a refusal lands in one place whichever of them asked.
 */

export interface DetachTarget {
  sessionId: string
  /** What the dialog says it is: the person-facing name of the session. */
  label: string
  /** Whether the session is doing, or is about to do, something a detach alone would leave running. */
  needsChoice: boolean
}

/** A session needs the stop choice while it is running, paused, or has background work the turn left behind.
 *  The gateway has the last word (an interrupted session awaiting a restart resume also needs it): with no choice made
 *  the request carries no `stop`, and its 409 STOP_CHOICE_REQUIRED reopens the dialog. */
export function needsStopChoice(node: Pick<SessionTreeNodeWire, "status" | "backgroundActivity" | "delegatedActivity">): boolean {
  if (node.status === "running" || isSessionWaiting(node.status)) return true
  return pendingWork(node.backgroundActivity, node.delegatedActivity, Date.now()) !== null
}

interface Refusal { sessionId: string; message: string }

export interface TodoDetachController {
  /** Operator controls only; false hides every control. */
  enabled: boolean
  refusal: Refusal | null
  pending: boolean
  dialog: DetachTarget | null
  /** Starts a detach: straight to the server when no choice is needed, otherwise opens the dialog. */
  request: (target: DetachTarget) => void
  confirm: (stop: boolean) => void
  cancel: () => void
  reattach: (sessionId: string) => void
  dismiss: () => void
}

const Controller = createContext<TodoDetachController | null>(null)

export function useTodoDetach(): TodoDetachController | null {
  return useContext(Controller)
}

type Call = { kind: "detach"; sessionId: string; stop?: boolean; target: DetachTarget } | { kind: "reattach"; sessionId: string }

export function TodoDetachProvider({ todoId, children }: { todoId: string; children: ReactNode }) {
  const qc = useQueryClient()
  const { operatorControls } = useTodoCapabilities()
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [dialog, setDialog] = useState<DetachTarget | null>(null)

  const act = useMutation<unknown, unknown, Call>({
    mutationFn: (call: Call) =>
      call.kind === "detach" ? detachTodoSession(todoId, call.sessionId, call.stop) : reattachTodoSession(todoId, call.sessionId),
    onMutate: () => setRefusal(null),
    onSuccess: () => setDialog(null),
    onError: (err, call) => {
      if (call.kind === "detach" && err instanceof TodoDetachError && err.code === "STOP_CHOICE_REQUIRED") {
        // The tree's status was older than the gateway's: ask, rather than guess.
        setDialog({ ...call.target, needsChoice: true })
        return
      }
      setDialog(null)
      setRefusal({ sessionId: call.sessionId, message: err instanceof Error ? err.message : "Request failed" })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["work-item-sessions", todoId] })
      void qc.invalidateQueries({ queryKey: ["work-item", todoId] })
    },
  })

  const request = useCallback((target: DetachTarget) => {
    setRefusal(null)
    if (target.needsChoice) setDialog(target)
    else act.mutate({ kind: "detach", sessionId: target.sessionId, target })
  }, [act])

  const value: TodoDetachController = {
    enabled: operatorControls,
    refusal,
    pending: act.isPending,
    dialog,
    request,
    confirm: (stop) => { if (dialog) act.mutate({ kind: "detach", sessionId: dialog.sessionId, stop, target: dialog }) },
    cancel: () => setDialog(null),
    reattach: (sessionId) => act.mutate({ kind: "reattach", sessionId }),
    dismiss: () => setRefusal(null),
  }
  return (
    <Controller.Provider value={value}>
      {children}
      {value.enabled && <StopChoiceDialog controller={value} />}
    </Controller.Provider>
  )
}

function StopChoiceDialog({ controller }: { controller: TodoDetachController }) {
  const target = controller.dialog
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) controller.cancel() }}>
      <DialogContent role="alertdialog" data-testid="detach-dialog">
        <DialogTitle>Detach {target?.label ?? "this session"}?</DialogTitle>
        <DialogDescription>
          It is still working. Stopping it ends its current turn; detaching only leaves it running, off this Todo.
        </DialogDescription>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={controller.cancel} className={DIALOG_CANCEL_CLASS}>Cancel</button>
          <button type="button" data-testid="detach-only" disabled={controller.pending} onClick={() => controller.confirm(false)} className={DIALOG_CANCEL_CLASS}>
            Detach only
          </button>
          <button type="button" data-testid="detach-stop" autoFocus disabled={controller.pending} onClick={() => controller.confirm(true)} className={DIALOG_ACTION_CLASS}>
            Stop and detach
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The server's own words for a refused detach or re-attach, above the rows it concerns. */
export function DetachRefusal({ controller }: { controller: TodoDetachController }) {
  if (!controller.refusal) return null
  return (
    <InlineMessage level="error" size="caption" as="div" data-testid="todo-detach-refusal" className="flex items-start gap-2 py-1 text-[12px]">
      <span className="min-w-0 flex-1" data-testid="todo-detach-refusal-message">{controller.refusal.message}</span>
      <button type="button" aria-label="Dismiss message" onClick={controller.dismiss} className="focus-outline flex-none rounded-[5px] px-1 outline-none">×</button>
    </InlineMessage>
  )
}

/** The row control: Detach, on a root, for someone who may. */
export function DetachButton({ target }: { target: DetachTarget }) {
  const controller = useTodoDetach()
  if (!controller?.enabled) return null
  return (
    <button
      type="button"
      data-testid={`session-tree-detach-${target.sessionId}`}
      aria-label={`Detach ${target.label} from this Todo`}
      disabled={controller.pending}
      onClick={() => controller.request(target)}
      className="focus-outline ml-auto flex-none rounded-[5px] px-1.5 py-[1px] text-[11.5px] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)] disabled:cursor-wait max-[700px]:min-h-[34px] max-[700px]:px-2.5"
    >
      Detach
    </button>
  )
}

/** "Detached (n)": collapsed until opened; each root says when and by whom, and offers Re-attach. */
export function DetachedGroup({
  detached,
  byName,
  renderNode,
}: {
  detached: DetachedRootWire[]
  byName: Map<string, Employee>
  renderNode: (node: SessionTreeNodeWire) => ReactNode
}) {
  const controller = useTodoDetach()
  const viewer = useViewer()
  const [open, setOpen] = useState(false)
  if (detached.length === 0) return null
  return (
    <div data-testid="session-tree-detached" className="mt-1 flex flex-col">
      <button
        type="button"
        data-testid="session-tree-detached-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="focus-outline flex min-h-[28px] items-center gap-1 rounded-[5px] text-left text-[12px] text-[var(--text-tertiary)] outline-none hover:text-[var(--text-secondary)]"
      >
        <ChevronRight size={11} aria-hidden className={open ? "rotate-90" : ""} />
        Detached ({detached.length})
      </button>
      {open && detached.map(({ node, detachment }) => (
        <div key={node.id} data-testid={`session-tree-detached-${node.id}`} className="flex flex-col">
          {renderNode(node)}
          <div className="flex min-h-[28px] items-center gap-2 pl-[2px] text-[11.5px] text-[var(--text-quaternary)]">
            <span className="min-w-0 truncate" data-testid={`session-tree-detached-meta-${node.id}`}>
              Detached {formatRelativeTime(detachment.createdAt)} by {detachment.createdBy === "operator" && viewer !== "member" ? "you" : displayNameOf(detachment.createdBy, byName, viewer)}
              {detachment.stopped ? " · stopped" : ""}
            </span>
            {controller?.enabled && (
              <button
                type="button"
                data-testid={`session-tree-reattach-${node.id}`}
                disabled={controller.pending}
                onClick={() => controller.reattach(node.id)}
                className="focus-outline ml-auto flex-none rounded-[5px] px-1.5 py-[1px] text-[var(--accent)] outline-none hover:bg-[var(--fill-quaternary)] disabled:cursor-wait max-[700px]:min-h-[34px] max-[700px]:px-2.5"
              >
                Re-attach
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
