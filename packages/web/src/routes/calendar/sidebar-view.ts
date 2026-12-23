import { useState } from "react"
import { NARROW_VIEWS, type NarrowView } from "./view-switch"

/* Which view the sidebar shows: Day until another is picked, and the one picked last from then on, in this browser. The tab's view is its own. */

const STORAGE_KEY = "hundredfold-calendar-sidebar-view"

export function storedSideView(): NarrowView {
  try {
    const kept = localStorage.getItem(STORAGE_KEY)
    return NARROW_VIEWS.find((view) => view.id === kept)?.id ?? "day"
  } catch {
    return "day"
  }
}

export function useSideView(): [NarrowView, (view: NarrowView) => void] {
  const [view, setView] = useState(storedSideView)
  const choose = (next: NarrowView) => {
    setView(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Storage is full or blocked: the choice holds while the sidebar is open.
    }
  }
  return [view, choose]
}
