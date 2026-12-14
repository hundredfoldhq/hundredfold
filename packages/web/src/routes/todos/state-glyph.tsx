import {
  Inbox,
  UserRound,
  Loader2,
  Search,
  Check,
  Pause,
  X,
  Clock,
  Workflow,
  MessageSquare,
  CornerDownRight,
  Target,
  Plug,
  type IconComponent,
} from "@/components/ui/icon"
import type { WorkItemSourceWire, WorkItemStatusWire } from "@/lib/api"
import { STATUS_LABEL, stateKeyOf, type StateKey } from "@/lib/todos"

/* GRS-021d — the state-circle primitive. A tinted disc + a glyph from the same
 * icon family the rest of the app uses. The disc
 * treatment (soft tinted fill, no border) is the new primitive; the glyph inside
 * is the shared family. A state is never told by colour alone: the disc is an
 * image named by its state ("Blocked"), with the same words as its tooltip,
 * unless it sits beside a label that already says them (`decorative`). */

export type StateGlyphKey = StateKey

interface GlyphSpec {
  Icon: IconComponent
  /** color-mix tint for the disc background (theme-aware via token). */
  bg: string
  /** glyph + text colour. */
  fg: string
  spin?: boolean
}

const SPEC: Record<StateGlyphKey, GlyphSpec> = {
  backlog: { Icon: Inbox, bg: "var(--fill-tertiary)", fg: "var(--text-tertiary)" },
  executing: { Icon: Loader2, bg: "var(--accent-fill)", fg: "var(--accent)", spin: true },
  review: {
    Icon: Search,
    bg: "color-mix(in srgb, var(--system-purple) 18%, transparent)",
    fg: "var(--system-purple)",
  },
  done: {
    Icon: Check,
    bg: "color-mix(in srgb, var(--system-green) 16%, transparent)",
    fg: "var(--system-green)",
  },
  blocked: {
    Icon: Pause,
    bg: "color-mix(in srgb, var(--system-orange) 18%, transparent)",
    fg: "var(--system-orange)",
  },
  cancelled: { Icon: X, bg: "var(--fill-tertiary)", fg: "var(--text-quaternary)" },
}

/** What each state is called, in the board's words (lib/todos.ts STATUS_LABEL). */
const STATE_NAME: Record<StateGlyphKey, string> = {
  backlog: STATUS_LABEL.backlog,
  executing: STATUS_LABEL.executing,
  review: STATUS_LABEL.in_review,
  done: STATUS_LABEL.done,
  blocked: STATUS_LABEL.blocked,
  cancelled: STATUS_LABEL.cancelled,
}

/** A tinted state disc. `size` is the disc diameter in px; the glyph scales to ~half. `decorative` hides it from
 *  assistive tech where a visible label beside it already names the state (a column's head). */
export function StateCircle({
  keyOf,
  size = 28,
  className,
  decorative = false,
}: {
  keyOf: StateGlyphKey
  size?: number
  className?: string
  decorative?: boolean
}) {
  const spec = SPEC[keyOf]
  const glyph = Math.round(size * 0.5)
  const name = STATE_NAME[keyOf]
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": name, title: name })}
      className={className}
      style={{
        display: "grid",
        placeItems: "center",
        flex: "none",
        width: size,
        height: size,
        borderRadius: "50%",
        background: spec.bg,
        color: spec.fg,
      }}
    >
      <spec.Icon size={glyph} className={spec.spin ? "animate-spin" : undefined} aria-hidden />
    </span>
  )
}

/** Convenience: a disc straight from a work-item status. */
export function StatusCircle({ status, size, className, decorative }: { status: WorkItemStatusWire; size?: number; className?: string; decorative?: boolean }) {
  return <StateCircle keyOf={stateKeyOf(status)} size={size} className={className} decorative={decorative} />
}

// ── Provenance glyphs (the whisper icon). Same icon family. ────────────────
const PROVENANCE_ICON: Record<WorkItemSourceWire, IconComponent> = {
  human: UserRound,
  delegation: CornerDownRight,
  cron: Clock,
  workflow: Workflow,
  session: MessageSquare,
  connector: Plug,
  goal: Target,
}

export function ProvenanceIcon({ source, size = 12, className }: { source: WorkItemSourceWire; size?: number; className?: string }) {
  const Icon = PROVENANCE_ICON[source]
  return <Icon size={size} className={className} aria-hidden />
}
