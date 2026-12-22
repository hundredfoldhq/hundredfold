import { ChevronLeft, ChevronRight, Copy, Link as LinkIcon, MoreHorizontal, Plus, Repeat } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Slot } from "@/contrib/slot"
import { AREAS } from "@/contrib/types"
import { gatewayTransport } from "@/lib/gateway-transport"
import { todoPath } from "@/lib/todo-id"
import { copyText as platformCopyText } from "@/platform"
import { KeepToggle } from "../board/keep-control"
import type { OpenTodoFromClick } from "./task-frame"

/* Todos v2 slice 6 — the task page's breadcrumb bar (design-doc §7.1, mock
 * task-detail.html). Board context › ancestor IDs › current ID + title. The
 * board name is the back affordance; copy-link and ⋯ sit at the bar's right.
 * Ancestors render as bare mono IDs; only the current segment carries the
 * title (single-line ellipsis — polish law 18). */

export interface CrumbAncestor {
  id: string
  title: string
}

/** The repeating Todo that made this Todo, named in the bar between the board (and the parent) and the Todo; it opens the repeat. */
export interface CrumbRepeat {
  title: string
  onOpen: (event: React.MouseEvent<HTMLElement>) => void
}

function Csep() {
  return (
    <ChevronRight
      size={11}
      aria-hidden
      className="relative top-px flex-none self-baseline text-[var(--text-quaternary)]"
    />
  )
}

export function CrumbBar({
  boardLabel,
  onBack,
  ancestors,
  repeat,
  id,
  title,
  onOpenAncestor,
  onCopyId,
  onAddRelation,
  mobile,
  kept,
  onKeep,
  pageSlots = true,
  mobileBackLabel = "Todos",
}: {
  boardLabel: string
  onBack: () => void
  ancestors: CrumbAncestor[]
  /** Present for a Todo a repeating Todo made, when this reader may see the repeat. */
  repeat?: CrumbRepeat | null
  id: string
  title: string
  onOpenAncestor: OpenTodoFromClick
  onCopyId: () => void
  /** Present where this reader may link Todos: offered in the More menu. */
  onAddRelation?: () => void
  mobile: boolean
  /** Whether this Todo is on the operator's Home board. */
  kept?: boolean
  onKeep?: (vars: { id: string; kept: boolean }) => void
  /** Plugin actions are page-scoped (a contribution reads its Todo from the URL), so a Todo shown
   *  as a tab of the chat layout renders none. */
  pageSlots?: boolean
  /** The phone's back control names where it goes: the Todos, or "Back" to the mention that opened it. */
  mobileBackLabel?: string
}) {
  const copyText = (text: string) => void platformCopyText(text)
  return (
    <div
      data-testid="task-crumb-bar"
      className={
        mobile
          ? "flex min-h-[52px] items-center gap-2 px-3.5 pb-2 pt-[calc(10px+var(--safe-top,0px))]"
          : "mx-auto flex min-h-[56px] w-full max-w-[1080px] items-center gap-2 px-6 pb-2 pt-3.5 @2xl:px-10"
      }
    >
      {mobile ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="task-crumb-back"
          onClick={onBack}
          className="-ml-2 min-h-11 flex-none gap-0.5 px-2 text-[15px] text-[var(--accent)]"
        >
          <ChevronLeft size={20} aria-hidden />
          {mobileBackLabel}
        </Button>
      ) : (
        <div className="-ml-2 flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden whitespace-nowrap pl-2">
          {/* Text sits on the 96px spine; the wash bleeds -8px (polish law 5). The segments mix
              13px sans and 11.5px mono, so they align on the text baseline, not by centring their
              boxes. An icon has no baseline of its own: it sits on the line with its bottom edge on
              it, nudged down to the text's cap-height centre (11px chevron: 1px; 12px icon: 1.5px). */}
          <button
            type="button"
            data-testid="task-crumb-board"
            onClick={onBack}
            className="focus-outline -mx-2 -my-1 rounded-lg px-2 py-1 text-[13px] font-medium text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-primary)]"
          >
            {boardLabel}
          </button>
          <Csep />
          {ancestors.map((ancestor) => (
            <span key={ancestor.id} className="flex flex-none items-baseline gap-2">
              <button
                type="button"
                data-testid={`task-crumb-${ancestor.id}`}
                onClick={(event) => onOpenAncestor(ancestor.id, event)}
                title={ancestor.title}
                className="focus-outline -mx-1 rounded-md px-1 text-[11.5px] tracking-[.04em] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)]"
                style={{ fontFamily: "var(--font-code)" }}
              >
                {ancestor.id}
              </button>
              <Csep />
            </span>
          ))}
          {repeat && (
            <span className="flex min-w-0 flex-none items-baseline gap-2">
              <button
                type="button"
                data-testid="task-crumb-repeat"
                aria-label={`${repeat.title}, repeating. Open the repeating Todo`}
                onClick={repeat.onOpen}
                className="focus-outline -mx-1 flex max-w-[220px] items-baseline gap-1 rounded-md px-1 text-[13px] font-medium text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-primary)]"
              >
                <Repeat size={12} aria-hidden className="relative top-[1.5px] flex-none self-baseline text-[var(--text-tertiary)]" />
                <span className="min-w-0 truncate">{repeat.title}</span>
              </button>
              <Csep />
            </span>
          )}
          <button
            type="button"
            data-testid="task-copy-id"
            aria-label={`Copy ${id}`}
            onClick={onCopyId}
            className="focus-outline -mx-1 flex min-h-[34px] flex-none items-center rounded-md px-1 text-[11.5px] tracking-[.04em] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)]"
            style={{ fontFamily: "var(--font-code)" }}
          >
            {id}
          </button>
          <span className="min-w-0 truncate text-[13px] font-medium text-[var(--text-primary)]">{title}</span>
        </div>
      )}

      <div className="ml-auto flex min-w-0 items-center gap-0.5">
        {/* Contributed actions lead the group so the app's own copy-link and ⋯
            stay where the muscle memory expects them, at the bar's edge. However
            many a plugin adds, they scroll within their own strip rather than
            pushing the app's two buttons off a 390px bar. */}
        {pageSlots && <Slot
          area={AREAS.todoDetailActions}
          variant="chip"
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
        />}
        {/* Absent while the Todo is still loading: no state to toggle yet. */}
        {kept !== undefined && onKeep && <KeepToggle id={id} kept={kept} onToggle={onKeep} className="size-[34px] rounded-[10px]" />}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Copy link to ${id}`}
          data-testid="task-copy-link"
          onClick={() => copyText(gatewayTransport().httpUrl(todoPath(id)))}
          className="flex-none text-[var(--text-tertiary)]"
        >
          <LinkIcon size={14} aria-hidden />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="More"
              data-testid="task-crumb-more"
              className="flex-none text-[var(--text-tertiary)]"
            >
              <MoreHorizontal size={16} aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="min-w-[180px] rounded-[var(--radius-lg)] p-1.5"
          >
            <DropdownMenuItem
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[9px] px-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)]"
              onClick={onCopyId}
            >
              <Copy size={13} aria-hidden />
              Copy ID
            </DropdownMenuItem>
            {onAddRelation && (
              <DropdownMenuItem
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[9px] px-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)]"
                data-testid="task-add-relation"
                onClick={onAddRelation}
              >
                <Plus size={13} aria-hidden />
                Add relation
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
