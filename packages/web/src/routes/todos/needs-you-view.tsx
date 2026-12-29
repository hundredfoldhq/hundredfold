import { useMemo, useState } from "react"
import { useHumanMentions } from "@/hooks/use-human-mentions"
import { humanTag, scanMentions, withPersonNames } from "@/lib/mentions"
import { Check, MessageSquareText } from "@/components/ui/icon"
import { AttachmentRefText } from "@/components/attachment-ref-preview"
import type { Employee, WorkItemCompactWire, WorkItemOpenDetailWire, WorkItemStatusWire } from "@/lib/api"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { EmployeeChip } from "@/components/ui/employee-chip"
import { isMemberIdentity, MemberProvenance } from "./attribution"
import { STATUS_LABEL, operatorSafeTodoError, provenanceLabel, publicWorkItemReference } from "@/lib/todos"
import { closeGateCounts, legalTargetsOnceRead, type CloseGateCounts } from "@/lib/legal-targets"
import { runConfirmingCascade } from "@/lib/cascade-close-confirm"
import { ATTENTION_COPY, ATTENTION_GROUPS, attentionKind, stopCauseQuote, type AttentionKind } from "./needs-you-support"
import { ProvenanceIcon, StatusCircle } from "./state-glyph"
import { reasonOf } from "./board/card"
import { useBoardTrees } from "./board/use-board"
import { useCardCloseGate } from "./pickers/close-gate"
import { useOpenDetails, useSetWorkItemStatus } from "./use-todos"
import { NeedsYouDecisionEntry } from "./needs-you-decision"
import { displayNameOf, formatRelativeTime, stopMoveOf } from "./util"

/* Todos v2 slice 6 stage C — the Attention inbox restyled to the approved
 * states mock (states.html §1, design-doc §6): a LIST, never a board. Kickers
 * in fixed order, true counts, oldest-first within a group (the
 * longest-waiting ask wins). Every entry is the same object: neutral card,
 * 34px state disc, title + mono ID line, then the VOICE (attribution row +
 * 2px-rail quote in the delegation language). Blocked entries unblock through
 * their legal manual exits. The menu consumes the same legalTargets() module and
 * close gate as the board menus and the pickers — one legality truth. */

function shortRef(id: string): string {
  return id.length > 18 ? `${id.slice(0, 17)}…` : id
}

/** Provenance attribution for unassigned items (moved here from the retired
 *  legacy row at the stage-C cutover — this inbox is its one consumer). */
function ProvChip({ source, sourceRef }: { source: WorkItemCompactWire["source"]; sourceRef?: string | null }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
      <ProvenanceIcon source={source} className="flex-none opacity-85" />
      <span className="truncate">{provenanceLabel(source, sourceRef)}</span>
    </span>
  )
}

function WorkRef({ item }: { item: WorkItemCompactWire }) {
  if (item.sessionRef) {
    // Gateway shape is { sessionId, ref? } — the ref suffix is the human label
    // when present, else the shortened session id.
    const sessionRef = publicWorkItemReference(item.sessionRef.ref) ?? publicWorkItemReference(item.sessionRef.sessionId)
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        <MessageSquareText size={12.5} aria-hidden />
        <span className="truncate">{sessionRef ? `Session · ${shortRef(sessionRef)}` : "Session"}</span>
      </span>
    )
  }
  if (isMemberIdentity(item.createdBy)) return <MemberProvenance identity={item.createdBy!} label={item.createdByLabel} />
  return <ProvChip source={item.source} sourceRef={item.sourceRef} />
}

/** The mock's mono ID line: `ACM-26 · In review`, `ACM-9 · escalated 2h`,
 *  `ACM-19 · blocked 1d`. Transport-only ids never render. */
export function attentionIdLine(
  item: WorkItemCompactWire,
  kind: AttentionKind,
  detail: WorkItemOpenDetailWire | undefined,
): string {
  const parts: string[] = []
  const publicId = publicWorkItemReference(item.id)
  if (publicId) parts.push(publicId)
  if (kind === "blocked") {
    const stop = stopMoveOf(detail?.events ?? [], "blocked")
    const at = stop?.event.createdAt ?? null
    const escalated = stop?.event.kind === "escalated" || stop?.entered === "escalated"
    parts.push(`${escalated ? "escalated" : "blocked"} ${formatRelativeTime(at ?? item.updatedAt).toLowerCase()}`)
  } else {
    parts.push(STATUS_LABEL[item.status])
  }
  return parts.join(" · ")
}

const BTN = "h-[34px] whitespace-nowrap rounded-[17px] px-3.5 text-[13px] font-semibold"

/** The exits, mounted only while the menu is open, so a Todo's own tree is read only for a menu someone is looking at. */
function RouteRows({
  item,
  held,
  onTransition,
  testId,
}: {
  item: WorkItemCompactWire
  held: CloseGateCounts | undefined
  onTransition: (id: string, status: WorkItemStatusWire, cascade?: boolean) => void
  testId: string
}) {
  const targets = legalTargetsOnceRead(item.status, useCardCloseGate(item.id, held))
  return targets.map((target) => (
    <DropdownMenuItem
      key={target.status}
      data-testid={`${testId}-${target.status}`}
      disabled={target.gated}
      aria-disabled={target.gated || undefined}
      onClick={() => {
        if (!target.gated) onTransition(item.id, target.status, target.cascade)
      }}
      className={`flex min-h-10 cursor-pointer flex-col items-start justify-center gap-0 rounded-[9px] px-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)] ${
        target.gated ? "cursor-default opacity-50" : ""
      }`}
    >
      <span className="flex items-center gap-2">
        <StatusCircle status={target.status} size={18} decorative />
        {STATUS_LABEL[target.status]}
      </span>
      {target.reason && (
        <span className="pl-[26px] text-[11px] font-normal text-[var(--text-tertiary)]">{target.reason}</span>
      )}
    </DropdownMenuItem>
  ))
}

/** Legal-exit menu (Route… / Unblock…): the same legalTargets() map the board
 *  drag and the pickers consume; every row carries its reason, gated ones at 50%. */
function RouteMenu({
  label,
  item,
  held,
  busy,
  onTransition,
  testId,
}: {
  label: string
  item: WorkItemCompactWire
  /** The close gate's counts, where the view holds the Todo's tree. Absent = the menu reads the Todo's own when it opens. */
  held: CloseGateCounts | undefined
  busy: boolean
  onTransition: (id: string, status: WorkItemStatusWire, cascade?: boolean) => void
  testId: string
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" data-testid={testId} disabled={busy} className={BTN}>
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-[220px] rounded-[var(--radius-lg)] p-1.5"
      >
        <RouteRows item={item} held={held} onTransition={onTransition} testId={testId} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The rail quote. A blocker comment tags the person it waits on (`@operator`, or a member as `@usr_<id>`); those read
 *  as names here as the thread's chips do. The people directory is asked only when the text carries such a tag. */
function QuoteText({ text }: { text: string }) {
  return scanMentions(text).some((token) => humanTag(token.name)) ? <PersonNamedQuote text={text} /> : <AttachmentRefText text={text} />
}

function PersonNamedQuote({ text }: { text: string }) {
  const humans = useHumanMentions()
  return <AttachmentRefText text={withPersonNames(text, humans)} />
}

function NeedsYouCard({
  item,
  detail,
  held,
  byName,
  resolving,
  onTransition,
  onOpen,
}: {
  item: WorkItemCompactWire
  detail: WorkItemOpenDetailWire | undefined
  held: CloseGateCounts | undefined
  byName: Map<string, Employee>
  resolving: boolean
  onTransition: (id: string, status: WorkItemStatusWire, cascade?: boolean) => void
  onOpen: (id: string) => void
}) {
  const kind = attentionKind(item)
  const tone = kind === "blocked" ? "var(--system-orange)" : "var(--accent)"
  const reason = reasonOf(item, detail)
  const quote = stopCauseQuote(item) ?? reason ?? ATTENTION_COPY[kind].fallback
  const railColor = `color-mix(in srgb, ${tone} 38%, transparent)`
  const idLine = attentionIdLine(item, kind, detail)

  return (
    <div
      data-testid="needs-item" data-anchor-id={publicWorkItemReference(item.id) ?? undefined}
      className="mb-2.5 rounded-[var(--radius-xl)] bg-[var(--bg-secondary)] p-[16px_18px] shadow-[var(--shadow-card)]"
    >
      {/* Head: 34px disc · title over the mono ID line. */}
      <button type="button" className="focus-outline flex w-full items-start gap-3 rounded-lg text-left outline-none" onClick={() => onOpen(item.id)}>
        <StatusCircle status={item.status} size={34} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold leading-[1.35] text-[var(--text-primary)]">
            {item.title}
          </span>
          {idLine && (
            <span
              className="mt-0.5 block text-[11px] tracking-[.04em] text-[var(--text-tertiary)]"
              style={{ fontFamily: "var(--font-code)" }}
            >
              {idLine}
            </span>
          )}
        </span>
      </button>

      {/* The employee speaking (attribution at the mock's 46px indent)… */}
      <div className="ml-[46px] mt-3 flex min-w-0 items-center gap-2 text-[13px]">
        {item.assignee ? (
          <>
            <EmployeeChip employee={item.assignee} displayName={displayNameOf(item.assignee, byName)} size={22} />
            <span className="text-[var(--text-tertiary)]">{ATTENTION_COPY[kind].verb}</span>
          </>
        ) : (
          <WorkRef item={item} />
        )}
        <span className="text-[11px] text-[var(--text-quaternary)]">{formatRelativeTime(item.updatedAt)}</span>
      </div>

      {/* …and their words behind the thread-rail (quote at 58px). */}
      <div className="relative ml-[58px] mt-[7px] py-0.5 pl-3">
        <span
          aria-hidden
          className="absolute bottom-[3px] left-0 top-[3px] w-[2px] rounded-[1px]"
          style={{ background: railColor }}
        />
        <p className="max-w-[62ch] text-[15px] leading-[1.55] text-[var(--text-secondary)]"><QuoteText text={quote} /></p>
      </div>

      <div className="ml-[58px] mt-3.5 flex flex-wrap items-center gap-2.5">
        {kind !== "deadline" && (
          <RouteMenu
            label="Unblock…"
            item={item}
            held={held}
            busy={resolving}
            onTransition={onTransition}
            testId="needs-unblock"
          />
        )}
        <Button variant="ghost" data-testid="needs-open" onClick={() => onOpen(item.id)} className={`${BTN} text-[var(--text-tertiary)]`}>
          Open
        </Button>
      </div>
    </div>
  )
}

/** Zero state — the states mock's "All quiet." card (§6). */
export function NeedsYouEmpty() {
  return (
    <div className="flex justify-center pt-10" data-testid="needs-you-empty">
      <div className="flex w-[330px] flex-col items-center rounded-[var(--radius-xl)] bg-[var(--bg-secondary)] p-[36px_24px] text-center shadow-[var(--shadow-card)]">
        <div
          className="grid size-16 place-items-center rounded-[22px]"
          style={{
            background: "color-mix(in srgb, var(--system-green) 13%, transparent)",
            color: "var(--system-green)",
            boxShadow: "var(--inset-shine)",
          }}
          aria-hidden
        >
          <Check size={26} />
        </div>
        <h2 className="mt-4 text-[20px] font-bold tracking-[-0.41px] text-[var(--text-primary)]">All quiet.</h2>
        <p className="mt-1.5 text-[14px] leading-[1.5] text-[var(--text-tertiary)]">
          Nothing needs you. Escalations and blocks land here the moment they exist.
        </p>
      </div>
    </div>
  )
}

export function NeedsYouView({
  items,
  byName,
  onOpen,
}: {
  items: WorkItemCompactWire[]
  byName: Map<string, Employee>
  onOpen: (id: string) => void
}) {

  // The voice needs the reason note + rounds (details); the route menus' close
  // gate takes its counts from the trees where this batch holds them.
  const detailIds = useMemo(() => items.map((item) => item.id).slice(0, 60), [items])
  const details = useOpenDetails(detailIds)
  const detailById = useMemo(() => {
    const map = new Map<string, WorkItemOpenDetailWire>()
    for (const d of details.data ?? []) map.set(d.workItem.id, d)
    return map
  }, [details.data])
  const trees = useBoardTrees(detailIds)
  const closeGateOf = (id: string) => {
    const tree = trees.data?.get(id)
    return tree && closeGateCounts(tree.root)
  }

  // Route…/Unblock… commit through the operator PUT lane; a refusal surfaces
  // the gateway's words in the view's own transient callout.
  const setStatus = useSetWorkItemStatus()
  const [callout, setCallout] = useState<string | null>(null)
  const onTransition = (id: string, status: WorkItemStatusWire, cascade?: boolean) => {
    setCallout(null)
    runConfirmingCascade(cascade, id, status, () => setStatus.mutate(
      { id, status, cascade },
      {
        onError: (error) => {
          setCallout(operatorSafeTodoError(error, "The gateway refused the move"))
          window.setTimeout(() => setCallout(null), 6000)
        },
      },
    ))
  }

  if (items.length === 0) return <NeedsYouEmpty />

  const grouped = ATTENTION_GROUPS.map((group) => ({
    ...group,
    // Oldest-first within a group — the longest-waiting ask wins (§6).
    items: items
      .filter((item) => attentionKind(item) === group.kind)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)),
  })).filter((group) => group.items.length > 0)

  return (
    <div data-testid="needs-you">
      {grouped.map((group) => (
        <section key={group.kind} data-testid={`needs-group-${group.kind}`}>
          <div
            className="mb-2 mt-6 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[.15em] text-[var(--text-secondary)] first:mt-0"
            style={{ fontFamily: "var(--font-code)" }}
          >
            {group.label}
            <span className="tracking-normal text-[var(--text-quaternary)]">{group.items.length}</span>
          </div>
          {group.items.map((item) => item.openDecision ? (
            <NeedsYouDecisionEntry
              key={item.id}
              item={item}
              idLine={attentionIdLine(item, group.kind, detailById.get(item.id))}
              onOpen={onOpen}
            />
          ) : (
            <NeedsYouCard
              key={item.id}
              item={item}
              detail={detailById.get(item.id)}
              held={closeGateOf(item.id)}
              byName={byName}
              resolving={setStatus.isPending}
              onTransition={onTransition}
              onOpen={onOpen}
            />
          ))}
        </section>
      ))}

      {callout && (
        <div
          role="status"
          data-testid="needs-callout"
          className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-[var(--radius-lg)] bg-overlay px-4 py-2.5 shadow-overlay text-[length:var(--text-footnote)] text-[var(--text-primary)]"
        >
          {callout}
        </div>
      )}
    </div>
  )
}
