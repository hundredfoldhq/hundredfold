/* The commands the operator ran last, newest first, by command id. It is read
 * back through whatever commands are available now, so an id that has gone
 * (a command only a certain page offers, or one a release renamed) is skipped
 * rather than shown as a dead row. Kept apart from the quick-open recents, which
 * remember places rather than commands. */

const KEY = "hundredfold-command-mru"
/** Kept longer than shown, so ids that are unavailable for a while do not push
 *  the ones that are out of the list. */
const KEPT = 20
export const MRU_SHOWN = 5

export function loadCommandMru(): string[] {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string").slice(0, KEPT) : []
  } catch {
    return []
  }
}

export function recordCommandUse(id: string): void {
  try {
    const next = [id, ...loadCommandMru().filter(seen => seen !== id)].slice(0, KEPT)
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // A store that refuses writes only costs the shortcut to this command.
  }
}
