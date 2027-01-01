// The canvas's tools, colour, pen width and zoom (contracts/screens.md, "The canvas"), in one quiet row.
import { useEffect, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Circle, Diamond, Eraser, FlowArrow, Frame, Hand, Minus, MousePointer, Pencil, Plus, Square, StickyNote, ZoomFit } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { NoteEditor } from "@/lib/notes-editor"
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
  { tool: "frame", name: "Frame", key: "F", icon: <Frame size={20} aria-hidden />, draws: true },
]

const SHAPES: Array<{ shape: State["shape"]; name: string; icon: ReactNode }> = [
  { shape: "rect", name: "Rectangle", icon: <Square size={20} aria-hidden /> },
  { shape: "ellipse", name: "Ellipse", icon: <Circle size={20} aria-hidden /> },
  { shape: "diamond", name: "Diamond", icon: <Diamond size={20} aria-hidden /> },
]

const COLOURS: Array<{ colour: State["colour"]; name: string; token: string }> = [
  { colour: "grey", name: "Grey", token: "var(--text-tertiary)" },
  { colour: "blue", name: "Blue", token: "var(--viz-series-1)" },
  { colour: "green", name: "Green", token: "var(--viz-series-6)" },
  { colour: "yellow", name: "Yellow", token: "var(--viz-series-4)" },
  { colour: "red", name: "Red", token: "var(--danger)" },
]

const WIDTHS = [{ width: 2, name: "Thin" }, { width: 6, name: "Medium" }, { width: 12, name: "Thick" }]

interface OneProps {
  label: string
  keys?: string
  chosen?: boolean
  onPress(): void
  children: ReactNode
}

function One({ label, keys, chosen, onPress, children }: OneProps) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={keys ? `${label} (${keys})` : label} aria-keyshortcuts={keys} aria-pressed={chosen} onClick={onPress} className={cn("size-11 md:size-11", chosen && CHOSEN)}>
      {children}
    </Button>
  )
}

const colourOf = (colour: State["colour"]) => COLOURS.find((one) => one.colour === colour)!.token

/** What the chosen tool draws with, in a small menu. */
function Options({ state, controls }: { state: State; controls: Controls }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Colour and kind" title="Colour and kind" className="size-11 md:size-11">
          <span aria-hidden className="block size-4 rounded-full border border-[var(--separator-opaque)]" style={{ background: colourOf(state.colour) }} />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Colour and kind" side="top" className="flex w-auto flex-col gap-1 p-2">
        {state.tool === "shape" && (
          <div role="group" aria-label="Shape" className="flex gap-1">
            {SHAPES.map((one) => <One key={one.shape} label={one.name} chosen={state.shape === one.shape} onPress={() => controls.setShape(one.shape)}>{one.icon}</One>)}
          </div>
        )}
        {state.tool === "pen" && (
          <div role="group" aria-label="Pen width" className="flex gap-1">
            {WIDTHS.map((one) => (
              <One key={one.width} label={one.name} chosen={state.penWidth === one.width} onPress={() => controls.setPenWidth(one.width)}>
                <span aria-hidden className="block w-5 rounded-full bg-current" style={{ height: one.width }} />
              </One>
            ))}
          </div>
        )}
        <div role="group" aria-label="Colour" className="flex gap-1">
          {COLOURS.map((one) => (
            <One key={one.colour} label={one.name} chosen={state.colour === one.colour} onPress={() => controls.setColour(one.colour)}>
              <span aria-hidden className="block size-5 rounded-full" style={{ background: one.token }} />
            </One>
          ))}
        </div>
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

export function CanvasBar({ controls, readOnly }: { controls: Controls; readOnly: boolean }) {
  const state = useCanvas(controls)
  const tools = TOOLS.filter((one) => !readOnly || !one.draws)
  const drawsWith = !readOnly && (state.tool === "shape" || state.tool === "arrow" || state.tool === "pen")
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-3">
      <div role="toolbar" aria-label="Canvas tools" data-note-canvas-bar className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-[var(--radius-lg)] border border-[var(--separator)] bg-[var(--bg)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-overlay)]">
        {tools.map((one) => <One key={one.tool} label={one.name} keys={one.key} chosen={state.tool === one.tool} onPress={() => controls.choose(one.tool)}>{one.icon}</One>)}
        {drawsWith && <Options state={state} controls={controls} />}
        <Between />
        <One label="Zoom out" onPress={() => controls.zoomBy(1 / 1.25)}><Minus size={20} aria-hidden /></One>
        <span data-note-zoom className="min-w-11 text-center text-[length:var(--text-caption1)] tabular-nums text-[var(--text-secondary)]">{Math.round(state.zoom * 100)}%</span>
        <One label="Zoom in" onPress={() => controls.zoomBy(1.25)}><Plus size={20} aria-hidden /></One>
        <One label="Fit everything" onPress={() => controls.fit()}><ZoomFit size={20} aria-hidden /></One>
      </div>
    </div>
  )
}
