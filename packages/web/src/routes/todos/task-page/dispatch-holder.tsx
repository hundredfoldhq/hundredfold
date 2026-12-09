import type { Employee } from "@/lib/api"
import { useOpenSession } from "@/components/chat/file-open-context"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"
import { displayNameOf } from "../util"
import { needsStopChoice, useTodoDetach } from "./todo-detach"
import { sessionRefLabel, useSessionDirectory } from "./session-ref"

/** One line in place of Dispatch when the gateway says it would refuse: it names the session holding the Todo, if
 *  one does, with Open and Detach, or else says why in the gateway's words. */
export function DetachedHolderLine({
  dispatch,
  tree,
  byName,
  resumeId,
}: {
  dispatch: Extract<TodoDispatchWire, { allowed: false }>
  tree: SessionTreeWire | undefined
  byName: Map<string, Employee>
  /** The assignee's session idle between turns, when there is one: the holder it names gets Resume, not a bare Open. */
  resumeId?: string
}) {
  const holder = dispatch.sessionId
  if (!holder) {
    return (
      <div data-testid="rail-dispatch-held" data-code={dispatch.code} className="min-h-[34px] py-[7px] text-[13px] text-[var(--text-tertiary)]">
        {dispatch.reason}
      </div>
    )
  }
  return <HolderRow holder={holder} dispatch={dispatch} tree={tree} byName={byName} resume={holder === resumeId} />
}

function HolderRow({
  holder,
  dispatch,
  tree,
  byName,
  resume,
}: {
  holder: string
  dispatch: Extract<TodoDispatchWire, { allowed: false }>
  tree: SessionTreeWire | undefined
  byName: Map<string, Employee>
  resume: boolean
}) {
  const openSession = useOpenSession()
  const directory = useSessionDirectory()
  const entry = directory?.[holder]
  const node = tree?.roots.find((root) => root.id === holder)
  const summary = holderSummary(entry?.employee, node?.status ?? entry?.status, byName)
  const label = sessionRefLabel(holder, directory, byName)
  return (
    <div data-testid="rail-dispatch-held" data-code={dispatch.code} data-session-id={holder} title={dispatch.reason} className="flex min-h-[34px] items-center gap-2 text-[13px]">
      <span className="min-w-0 truncate text-[var(--text-secondary)]">{summary}</span>
      <span className="ml-auto flex flex-none items-center gap-1">
        <button
          type="button"
          data-testid={resume ? "rail-resume" : "rail-dispatch-held-open"}
          data-session-id={resume ? holder : undefined}
          title={resume ? "This Todo's session is idle between turns. Dispatch would start a second attempt, so message that session to resume it." : undefined}
          onClick={() => openSession(holder)}
          className="focus-outline rounded-[5px] px-1.5 text-[12px] text-[var(--accent)] outline-none hover:bg-[var(--fill-quaternary)] max-[700px]:min-h-[34px] max-[700px]:px-2.5"
        >
          {resume ? "Resume" : "Open"}
        </button>
        <DetachHolder holder={holder} label={label} needsChoice={node ? needsStopChoice(node) : false} />
      </span>
    </div>
  )
}

function DetachHolder({ holder, label, needsChoice }: { holder: string; label: string; needsChoice: boolean }) {
  const controller = useTodoDetach()
  if (!controller?.enabled) return null
  return (
    <button
      type="button"
      data-testid="rail-dispatch-held-detach"
      aria-label={`Detach ${label} from this Todo`}
      disabled={controller.pending}
      onClick={() => controller.request({ sessionId: holder, label, needsChoice })}
      className="focus-outline rounded-[5px] px-1.5 text-[12px] text-[var(--accent)] outline-none hover:bg-[var(--fill-quaternary)] disabled:cursor-wait max-[700px]:min-h-[34px] max-[700px]:px-2.5"
    >
      Detach
    </button>
  )
}

/** "Held by Mason's idle session". */
function holderSummary(employee: string | null | undefined, status: string | null | undefined, byName: Map<string, Employee>): string {
  const owner = employee ? `${displayNameOf(employee, byName)}'s` : "a"
  return `Held by ${owner} ${status ? `${status} ` : ""}session`
}
