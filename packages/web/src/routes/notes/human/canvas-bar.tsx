// The canvas's tools, colour, pen width and zoom (contracts/screens.md, "The canvas"), in one quiet row.
import { useEffect, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Circle, Diamond, Eraser, FlowArrow, FrameCorners, Hand, Minus, MousePointer, Pencil, Plus, Redo2, Undo2, Square, StickyNote, ZoomFit } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { NoteEditor } from "@/lib/notes-editor"
import { CANVAS_INKS } from "@/lib/notes-editor/canvas-inks"
import { useIsDark } from "../note-shell"
import { cn } from "@/lib/utils"

type Controls = NonNullable<NoteEditor["canvas"]>
type State = ReturnType<Controls["state"]>
type Tool = State["tool"]

const CHOSEN = "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]"

/** With the key the editor gives each. */
const TOOLS: Array<{ tool: Tool; name: string; key: string; icon: ReactNode; draws: boolean }> = [
  { tool: "select", name: "Select", key: "V", icon: <MousePointer size={20} aria-hidden />, draws: false },
  { tool: "hand", name: "Move around", key: "H", icon: <Hand size={20} aria-hidden />, draws: false },
  { tool: "card", name: "Card", key: "N", icon: <StickyNote size={20} aria-hidden />, draws: true },
  { tool: "shape", name: "Shape", key: "S", icon: <Square size={20} aria-hidden />, draws: true },
  { tool: "arrow", name: "Arrow", key: "C", icon: <FlowArrow size={20} aria-hidden />, draws: true },
  { tool: "pen", name: "Pen", key: "P", icon: <Pencil size={20} aria-hidden />, draws: true },
  { tool: "eraser", name: "Eraser", key: "E", icon: <Eraser size={20} aria-hidden />, draws: true },
  { tool: "frame", name: "Frame", key: "F", icon: <FrameCorners size={20} aria-hidden />, draws: true },
]

const SHAPES: Array<{ shape: State["shape"]; name: string; icon: ReactNode }> = [
  { shape: "rect", name: "Rectangle", icon: <Square size={20} aria-hidden /> },
  { shape: "ellipse", name: "Ellipse", icon: <Circle size={20} aria-hidden /> },
  { shape: "diamond", name: "Diamond", icon: <Diamond size={20} aria-hidden /> },
]

const COLOURS: Array<{ colour: State["colour"]; name: string }> = [
  { colour: "grey", name: "Grey" },
  { colour: "blue", name: "Blue" },
  { colour: "green", name: "Green" },
  { colour: "yellow", name: "Yellow" },
  { colour: "red", name: "Red" },
]

const WIDTHS = [{ width: 2, name: "Thin" }, { width: 6, name: "Medium" }, { width: 12, name: "Thick" }]

interface OneProps extends Omit<ComponentProps<typeof Button>, "aria-label"> {
  label: string
  keys?: string
  chosen?: boolean
}

function One({ label, keys, chosen, className, ...props }: OneProps) {
  return <Button variant="ghost" size="icon" aria-label={label} title={keys ? `${label} (${keys})` : label} aria-keyshortcuts={keys} aria-pressed={chosen} className={cn("size-11 md:size-11", chosen && CHOSEN, className)} {...props} />
}

/** What the pressed tool draws with. */
function Options({ state, controls }: { state: State; controls: Controls }) {
  const theme = useIsDark() ? "dark" : "light"
  return (
    <>
      {state.tool === "shape" && (
        <div role="group" aria-label="Shape" className="flex gap-1">
          {SHAPES.map((one) => <One key={one.shape} label={one.name} chosen={state.shape === one.shape} onClick={() => controls.setShape(one.shape)}>{one.icon}</One>)}
        </div>
      )}
      {state.tool === "pen" && (
        <div role="group" aria-label="Pen width" className="flex gap-1">
          {WIDTHS.map((one) => (
            <One key={one.width} label={one.name} chosen={state.penWidth === one.width} onClick={() => controls.setPenWidth(one.width)}>
              <span aria-hidden className="block w-5 rounded-full bg-current" style={{ height: one.width }} />
            </One>
          ))}
        </div>
      )}
      <div role="group" aria-label="Colour" className="flex gap-1">
        {COLOURS.map((one) => (
          <One key={one.colour} label={one.name} chosen={state.colour === one.colour} onClick={() => controls.setColour(one.colour)}>
            <span aria-hidden className="block size-5 rounded-full" style={{ background: CANVAS_INKS[one.colour][theme] }} />
          </One>
        ))}
      </div>
    </>
  )
}

const HAS_OPTIONS: Tool[] = ["shape", "arrow", "pen"]

/** One tool. Pressing one that draws in a colour also opens what it draws with, above it, and the row stays as it is. */
function Pick({ one, state, controls }: { one: (typeof TOOLS)[number]; state: State; controls: Controls }) {
  const button = (
    <One label={one.name} keys={one.key} chosen={state.tool === one.tool} onClick={() => controls.choose(one.tool)}>{one.icon}</One>
  )
  if (!HAS_OPTIONS.includes(one.tool)) return button
  return (
    <Popover>
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent aria-label={`${one.name}: colour and kind`} side="top" className="flex w-auto flex-col gap-1 p-2">
        <Options state={state} controls={controls} />
      </PopoverContent>
    </Popover>
  )
}

function useCanvas(controls: Controls): State {
  const [state, setState] = useState(() => controls.state())
  useEffect(() => controls.onChange(() => setState(controls.state())), [controls])
  return state
}

const Between = () => <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-[var(--separator)]" />

/** Undo and redo, greyed where there is nothing to do. */
function History({ editor }: { editor: NoteEditor }) {
  const read = () => ({ undo: editor.canUndo(), redo: editor.canRedo() })
  const [can, setCan] = useState(read)
  useEffect(() => {
    setCan(read())
    return editor.onHistory(() => setCan(read()))
    // `read` asks the editor anew each time.
  }, [editor])
  return (
    <>
      <Between />
      <One label="Undo" disabled={!can.undo} onClick={() => editor.undo()}><Undo2 size={20} aria-hidden /></One>
      <One label="Redo" disabled={!can.redo} onClick={() => editor.redo()}><Redo2 size={20} aria-hidden /></One>
    </>
  )
}

/**
 * The tools' letters, from a button of this bar: the editor hears them only while it is the one in hand, and the app
 * would take `N` for a new chat.
 */
const byLetter = (tools: typeof TOOLS, controls: Controls) => (event: KeyboardEvent) => {
  const one = tools.find(({ key }) => key === event.key.toUpperCase())
  if (!one || event.ctrlKey || event.metaKey || event.altKey) return
  event.preventDefault()
  event.stopPropagation()
  controls.choose(one.tool)
}

interface CanvasBarProps {
  editor: NoteEditor & { canvas: Controls }
  readOnly: boolean
  /** A phone: there is nothing to pick, and the bar says why. */
  viewOnly: boolean
}

export function CanvasBar({ editor, readOnly, viewOnly }: CanvasBarProps) {
  const controls = editor.canvas
  const state = useCanvas(controls)
  const tools = viewOnly ? [] : TOOLS.filter((one) => !readOnly || !one.draws)
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col items-center gap-1 p-3">
      {viewOnly && <p data-note-canvas-view-only className="m-0 rounded-full bg-[var(--bg)] px-3 py-1 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">View only on a phone</p>}
      <div role="toolbar" aria-label="Canvas tools" data-note-canvas-bar onKeyDown={byLetter(tools, controls)} className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-[var(--radius-lg)] border border-[var(--separator)] bg-[var(--bg)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-overlay)]">
        {tools.map((one) => <Pick key={one.tool} one={one} state={state} controls={controls} />)}
        {!readOnly && !viewOnly && <History editor={editor} />}
        {!viewOnly && <Between />}
        <One label="Zoom out" onClick={() => controls.zoomBy(1 / 1.25)}><Minus size={20} aria-hidden /></One>
        <span data-note-zoom className="min-w-11 text-center text-[length:var(--text-caption1)] tabular-nums text-[var(--text-secondary)]">{Math.round(state.zoom * 100)}%</span>
        <One label="Zoom in" onClick={() => controls.zoomBy(1.25)}><Plus size={20} aria-hidden /></One>
        <One label="Fit everything" onClick={() => controls.fit()}><ZoomFit size={20} aria-hidden /></One>
      </div>
    </div>
  )
}
