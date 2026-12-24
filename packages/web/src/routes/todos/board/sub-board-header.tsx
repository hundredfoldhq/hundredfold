import type { ReactNode } from "react"
import { ExternalLink, Folder, RefreshCw } from "@/components/ui/icon"
import type { WorkItemTreeWire } from "@/lib/api"
import { stateKeyOf } from "@/lib/todos"
import { StateCircle } from "../state-glyph"
import { rollupOf } from "./card"
import type { SubBoardDepth } from "./board-route"

/* The strip that heads a sub-board in place of the board's title: the root Todo (id, state, title, roll-up and
 * a way to open it) and the depth toggle. It is a strip, not a card: the root is not one of the board's Todos,
 * so it has no column and cannot be dragged. The toggle is two native radios in HeroUI's tabs classes, as the
 * phone's Board | List switch is (board-view-switch.tsx): arrow keys for free, no tabs runtime in the chunk. */

const DEPTHS: readonly { id: SubBoardDepth; label: string }[] = [
  { id: "children", label: "Children" },
  { id: "all", label: "All levels" },
]

/** What the heading says before the root's tree lands or when it never does: a failed read is not an unknown Todo. */
function rootHeading(root: WorkItemTreeWire["root"] | undefined, missing: boolean, error: boolean): string {
  if (root) return root.title
  if (error) return "This Todo could not be loaded"
  return missing ? "This Todo is not available" : ""
}

function DepthToggle({ value, onChange }: { value: SubBoardDepth; onChange: (depth: SubBoardDepth) => void }) {
  return (
    <div className="tabs" data-orientation="horizontal">
      <div className="tabs__list-container">
        <div role="radiogroup" aria-label="Sub-board depth" className="tabs__list" data-orientation="horizontal" data-testid="sub-board-depth">
          {DEPTHS.map((depth) => (
            <label
              key={depth.id}
              className="tabs__tab h-9 min-w-20 cursor-pointer whitespace-nowrap"
              data-selected={value === depth.id}
              data-testid={`sub-board-depth-${depth.id}`}
            >
              <input
                type="radio"
                name="sub-board-depth"
                value={depth.id}
                checked={value === depth.id}
                onChange={() => onChange(depth.id)}
                className="sr-only"
              />
              {depth.label}
            </label>
          ))}
        </div>
      </div>
    </div>
  )
}

function HeaderAction({ testId, onClick, children }: { testId: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="focus-outline flex h-8 flex-none items-center gap-1.5 rounded-full px-2.5 text-[calc(12px*var(--text-scale))] font-medium text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)]"
    >
      {children}
    </button>
  )
}

function RetryAction({ onRetry }: { onRetry: () => void }) {
  return (
    <HeaderAction testId="sub-board-retry" onClick={onRetry}>
      <RefreshCw size={13} aria-hidden />
      Retry
    </HeaderAction>
  )
}

/** Only where there is a project to place does a phone's line wrap: without one it reads as it always has. */
const rootLineClass = (root: WorkItemTreeWire["root"] | undefined) =>
  `flex min-w-0 flex-1 basis-64 items-center gap-2.5 ${root?.project ? "max-[700px]:flex-wrap max-[700px]:gap-y-1" : ""}`

/** The project the root is in, which all its sub-Todos share. */
function RootProject({ project }: { project: WorkItemTreeWire["root"]["project"] }) {
  if (!project) return null
  return (
    <span
      data-testid="sub-board-project"
      title={project.name}
      // A phone's line has no room beside the title, so there the project has one of its own under it.
      className="flex min-w-0 max-w-[40%] flex-none items-center gap-1.5 text-[calc(12px*var(--text-scale))] text-[var(--text-secondary)] max-[700px]:order-last max-[700px]:max-w-full max-[700px]:basis-full"
    >
      <Folder size={12} aria-hidden className="flex-none" />
      <span className="truncate">{project.name}{project.archived && " (archived)"}</span>
    </span>
  )
}

function RootLine({ rootId, tree, missing, error, onRetry, onOpenRoot, pageHeading }: {
  rootId: string
  tree: WorkItemTreeWire | undefined
  missing: boolean
  error: boolean
  onRetry: () => void
  onOpenRoot: () => void
  pageHeading: boolean
}) {
  const Heading = pageHeading ? "h1" : "h2"
  const root = tree?.root
  const rollup = rollupOf(tree, root?.status ?? "backlog")
  return (
    <div className={rootLineClass(root)}>
      {root && <StateCircle keyOf={stateKeyOf(root.status)} size={18} className="flex-none" />}
      <span
        className="flex-none text-[calc(12px*var(--text-scale))] tracking-[.04em] text-[var(--text-tertiary)]"
        style={{ fontFamily: "var(--font-code)" }}
        data-testid="sub-board-root-id"
      >
        {rootId}
      </span>
      <Heading
        data-testid="sub-board-root-title"
        className="min-w-0 truncate text-[calc(17px*var(--text-scale))] font-semibold text-[var(--text-primary)]"
      >
        {rootHeading(root, missing, error)}
      </Heading>
      <RootProject project={root?.project} />
      {rollup && (
        <span data-testid="sub-board-rollup" className="flex-none text-[calc(12px*var(--text-scale))] tabular-nums text-[var(--text-tertiary)]">
          {rollup.closed}/{rollup.total} done
        </span>
      )}
      {error && <RetryAction onRetry={onRetry} />}
      <HeaderAction testId="sub-board-open-root" onClick={onOpenRoot}>
        <ExternalLink size={13} aria-hidden />
        Open
      </HeaderAction>
    </div>
  )
}

export function SubBoardHeader({
  depth,
  onDepth,
  pageHeading = false,
  ...root
}: {
  rootId: string
  tree: WorkItemTreeWire | undefined
  /** The root Todo could not be read: unknown, or not one this person may see. */
  missing: boolean
  /** The read failed before it could answer, so the header offers a retry instead of calling the Todo missing. */
  error: boolean
  onRetry: () => void
  depth: SubBoardDepth
  onDepth: (depth: SubBoardDepth) => void
  onOpenRoot: () => void
  /** The sub-board is a page of its own (a board member's), so its Todo's title is the page's heading, not a section's. */
  pageHeading?: boolean
}) {
  return (
    <div data-testid="sub-board-header" className="flex flex-wrap items-center gap-x-4 gap-y-2 pr-10 max-[700px]:pr-12">
      <RootLine {...root} pageHeading={pageHeading} />
      <DepthToggle value={depth} onChange={onDepth} />
    </div>
  )
}
