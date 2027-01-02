// The bar of a custom app in a note: which app it is, the way to its own tab, and what somebody who can edit the note may do with it.
import { useMemo, useRef, useState } from "react"
import { appIconComponent } from "@/apps/app-icon"
import type { AppRow } from "@/apps/types"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { ExternalLink, MoreHorizontal, Puzzle } from "@/components/ui/icon"
import type { NoteAppActions } from "@/lib/notes-editor/app-block/apps"
import type { AppPart } from "@hundredfold/gateway-events"

const SIZES = {
  page: [["Small", 320, 240], ["Medium", 480, 360], ["Large", 0, 560]],
  // There is no edge of the note to reach.
  canvas: [["Small", 320, 240], ["Medium", 480, 360], ["Large", 960, 640]],
} as const

interface AppBarProps {
  row: AppRow | undefined
  name: string
  part: AppPart
  /** Makes where the reader has gone to in the app the page it opens at, if a note can hold that and does not. */
  onKeep?: () => void
  onOpen?: () => void
  /** On the canvas itself, which moves and resizes it. */
  onCanvas?: boolean
  /** What may be changed, where the note may be. */
  actions: NoteAppActions | null
}

interface Choices {
  actions: NoteAppActions
  /** What can be done with it as the menu is opened. */
  can: { move: readonly [up: boolean, down: boolean]; change: boolean }
  choose(act: () => void): () => void
}

const whatCan = (actions: NoteAppActions): Choices["can"] => ({ move: [actions.canMove(-1), actions.canMove(1)], change: !actions.isLocked() })

/** How large it is, and on the page where it stands, for somebody who cannot drag. The arrow keys move what is selected on the canvas. */
function SizeAndPlace({ actions, can, onCanvas, choose }: Choices & { onCanvas?: boolean }) {
  return (
    <>
      {SIZES[onCanvas ? "canvas" : "page"].map(([label, width, height]) => <DropdownMenuItem key={label} disabled={!can.change} onClick={choose(() => actions.change({ width, height }))}>{label}</DropdownMenuItem>)}
      {!onCanvas && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!can.move[0]} onClick={choose(() => actions.move(-1))}>Move up</DropdownMenuItem>
        <DropdownMenuItem disabled={!can.move[1]} onClick={choose(() => actions.move(1))}>Move down</DropdownMenuItem>
      </>}
    </>
  )
}

/** Not while it is locked on the canvas, where no key removes it either. */
function Remove({ actions, can, choose }: Choices) {
  return <DropdownMenuItem disabled={!can.change} onClick={choose(actions.remove)}>Remove from the note</DropdownMenuItem>
}

function More({ row, name, part, onKeep, onCanvas, actions }: AppBarProps & { actions: NoteAppActions }) {
  const other = part === "page" ? "panel" : "page"
  const chose = useRef(false)
  const [can, setCan] = useState<Choices["can"]>({ move: [false, false], change: true })
  const choose = (act: () => void) => () => {
    chose.current = true
    act()
    // At once, and not when the menu has closed: a key pressed meanwhile is the note's.
    actions.leave()
  }
  /** The menu gives the focus back to its button, where the note would not hear the keys that undo what was chosen. */
  const focused = () => {
    if (!chose.current) return
    chose.current = false
    actions.leave()
  }
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) setCan(whatCan(actions)) }}>
      <DropdownMenuTrigger asChild onFocus={focused}>
        <Button variant="ghost" size="icon-xs" aria-label={`More for ${name}`}><MoreHorizontal size={16} className="size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {row?.hasPage && row.hasPanel && <DropdownMenuItem onClick={choose(() => actions.change({ part: other }))}>{`Show its ${other}`}</DropdownMenuItem>}
        {onKeep && <DropdownMenuItem onClick={choose(onKeep)}>Always open here</DropdownMenuItem>}
        <SizeAndPlace actions={actions} can={can} onCanvas={onCanvas} choose={choose} />
        <DropdownMenuSeparator />
        <Remove actions={actions} can={can} choose={choose} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AppBar(props: AppBarProps) {
  const { row, name, onOpen, actions } = props
  const Icon = useMemo(() => (row ? appIconComponent(row) : Puzzle), [row])
  return (
    <div data-note-app-bar className="flex h-8 shrink-0 items-center gap-1.5 border-b border-[var(--separator)] pl-2.5 pr-1 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      <Icon size={14} />
      {/* Not `truncate`: the editor's stylesheet has a class of that name. */}
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap leading-4 font-[var(--weight-medium)]">{name}</span>
      {onOpen && <Button variant="ghost" size="icon-xs" aria-label={`Open ${name} in a tab`} onClick={onOpen}><ExternalLink size={14} className="size-3.5" /></Button>}
      {actions && <More {...props} actions={actions} />}
    </div>
  )
}
