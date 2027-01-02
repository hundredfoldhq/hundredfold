// An app's box in the first drawing of a note: its bar, and nothing in it until the editor draws the app.
import { readAppLine, type AppPlace } from "@hundredfold/gateway-events"
import { drawnSize } from "@/lib/notes-editor/app-block/size"
import { AppBar } from "./bar"
import { NOWHERE, useNamed } from "./note-app"

export function AppBox({ line, size }: { line: string; size: { width: number; height: number } | undefined }) {
  const place: AppPlace = readAppLine(line) ?? NOWHERE
  const { row, name } = useNamed(place, true)
  const { width, height } = drawnSize(size?.width, size?.height)
  // The box is as wide as the note, and the words stand in from its edge.
  return (
    <div
      data-note-app-first
      className="my-3.5 -ml-[9px] flex max-w-[calc(100%+9px)] flex-col overflow-hidden rounded-[var(--radius-md)] border border-[color-mix(in_oklab,var(--text-primary)_14%,transparent)]"
      style={{ width: width || "calc(100% + 9px)", height }}
    >
      <AppBar row={row} name={name} part={place.part} actions={null} />
    </div>
  )
}
