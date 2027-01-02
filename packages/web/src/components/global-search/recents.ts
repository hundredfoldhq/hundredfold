const RECENT_KEY = "hundredfold-command-recent"
const MAX_RECENT = 5

export interface RecentItem {
  id: string
  label: string
  href: string
  type: string
  /** A note's icon. */
  look?: "page" | "canvas" | "markdown"
}

const PERSON_NOTE = /^\/notes\/people\/([^/?#]+)/

/** The person's note an address opens, if it opens one. */
export const personNoteOf = (href: string): string | undefined => PERSON_NOTE.exec(href)?.[1]

/** What the browser may keep of a recent: of a person's note its address and no title (FR-032). */
const kept = (item: RecentItem): RecentItem => (personNoteOf(item.href) ? { ...item, label: "", look: undefined } : item)

/** At most `MAX_RECENT`, however many a longer-lived store happens to hold —
 *  the cap belongs to the list, not only to the last thing that wrote it. */
export function loadRecent(): RecentItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    return raw ? (JSON.parse(raw) as RecentItem[]).slice(0, MAX_RECENT).map(kept) : []
  } catch {
    return []
  }
}

export function saveRecent(item: RecentItem) {
  const items = loadRecent().filter(r => r.id !== item.id)
  items.unshift(kept(item))
  localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, MAX_RECENT)))
}
