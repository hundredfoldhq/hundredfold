// The custom apps of an open note: which there are to put in it, and the drawing of each that is in it, where the editor makes room.
import { useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { appIconComponent } from "@/apps/app-icon"
import { useAppDirectory } from "@/apps/directory"
import type { AppRow } from "@/apps/types"
import type { NoteApps } from "@/lib/notes-editor"
import { NoteApp, type ShownApp } from "./note-app"
import { useAppStarts, type AppStart } from "./starts"

let shown = 0

const canBePut = (row: AppRow) => row.enabled && (row.hasPage || row.hasPanel)

function Icon({ row }: { row: AppRow }) {
  const Drawn = appIconComponent(row)
  return <Drawn size={20} />
}

/** Each app's picture, drawn out of sight for the editor's menu to copy. */
function useIcons(rows: readonly AppRow[]) {
  const held = useRef(new Map<string, HTMLElement>())
  const holderOf = (id: string) => {
    if (!held.current.has(id)) held.current.set(id, document.createElement("span"))
    return held.current.get(id)!
  }
  const drawn = rows.map((row) => createPortal(<Icon row={row} />, holderOf(row.id), row.id))
  return { drawn, iconOf: (id: string) => held.current.get(id)?.firstElementChild ?? null }
}

export function useNoteApps(note: string, kept: readonly AppStart[] | undefined): { apps: NoteApps; drawn: ReactNode } {
  const [places, setPlaces] = useState<readonly (ShownApp & { key: number })[]>([])
  const rows = useAppDirectory().filter(canBePut)
  const icons = useIcons(rows)
  const now = useRef({ rows, iconOf: icons.iconOf })
  now.current = { rows, iconOf: icons.iconOf }
  const starts = useAppStarts(note, kept)
  const apps = useMemo<NoteApps>(() => ({
    list: () => now.current.rows.map(({ id, name, hasPage }) => ({ name: name || id, place: { app: id, path: "/", part: hasPage ? "page" : "panel" }, icon: now.current.iconOf(id) })),
    show(element, view, actions) {
      // A new one each time the editor puts the block in the page: a frame that is moved starts again in any case.
      const place = { key: ++shown, element, view, actions }
      setPlaces((all) => [...all, place])
      return () => setPlaces((all) => all.filter((one) => one !== place))
    },
  }), [])
  return { apps, drawn: <>{places.map(({ key, ...place }) => createPortal(<NoteApp {...place} starts={starts} />, place.element, String(key)))}{icons.drawn}</> }
}
