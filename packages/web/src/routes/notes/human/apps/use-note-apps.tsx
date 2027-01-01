// The custom apps of an open note: the editor makes room for each, and this draws them there.
import { useMemo, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { NoteApps } from "@/lib/notes-editor"
import { NoteApp, type ShownApp } from "./note-app"
import { useAppStarts, type AppStart } from "./starts"

let shown = 0

export function useNoteApps(note: string, kept: readonly AppStart[] | undefined): { apps: NoteApps; drawn: ReactNode } {
  const [places, setPlaces] = useState<readonly (ShownApp & { key: number })[]>([])
  const starts = useAppStarts(note, kept)
  const apps = useMemo<NoteApps>(() => ({
    show(element, view, actions) {
      // A new one each time the editor puts the block in the page: a frame that is moved starts again in any case.
      const place = { key: ++shown, element, view, actions }
      setPlaces((all) => [...all, place])
      return () => setPlaces((all) => all.filter((one) => one !== place))
    },
  }), [])
  return { apps, drawn: places.map(({ key, ...place }) => createPortal(<NoteApp {...place} starts={starts} />, place.element, String(key))) }
}
