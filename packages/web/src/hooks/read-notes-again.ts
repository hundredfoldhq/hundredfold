/** How often the people's notes are read again as changes to them are heard of. Those that come close together are read together. */
import type { QueryClient } from '@tanstack/react-query'
import { GLOBAL_SEARCH_KEY } from '@/components/global-search/use-global-search'
import { HUMAN_NOTES_KEY } from '@/routes/notes/people'

/** The clients that owe the people's notes one more read, once the read that is out has come back. */
const readsOwed = new WeakSet<QueryClient>()

/**
 * Reads the people's notes again after a change to one. A read already out is let finish, since changes can come faster
 * than a slow line answers and starting over at each would never show the list, and is followed by one more, as what it
 * brings may be from before the change. A note that has gone does not wait: a read from before that could name it.
 */
function readNotesAgain(qc: QueryClient, gone: boolean): void {
  const notes = { queryKey: HUMAN_NOTES_KEY }
  if (gone) {
    // A first read still out may have been answered before this change, and would be kept as fresh: it is asked again.
    void qc.cancelQueries({ ...notes, predicate: (query) => query.state.data === undefined })
    return void qc.invalidateQueries(notes)
  }
  if (!qc.isFetching(notes)) return void qc.invalidateQueries(notes)
  if (readsOwed.has(qc)) return
  readsOwed.add(qc)
  const unsubscribe = qc.getQueryCache().subscribe(() => {
    if (qc.isFetching(notes)) return
    unsubscribe()
    readsOwed.delete(qc)
    void qc.invalidateQueries(notes)
  })
}

/** Changes no further apart than this are one run of them. */
export const NOTES_QUIET_MS = 200
/** A run that goes on is read this often meanwhile. */
export const NOTES_WAIT_MS = 1_000

interface Run {
  /** Something has been heard since the last read, and whether any of it was that a note is gone. */
  more: boolean
  gone: boolean
  since: number
  timer?: ReturnType<typeof setTimeout>
}

const runs = new WeakMap<QueryClient, Run>()

function read(qc: QueryClient, gone: boolean): void {
  readNotesAgain(qc, gone)
  // A search that is showing can name it, and may now find other words in it.
  void qc.invalidateQueries({ queryKey: GLOBAL_SEARCH_KEY })
}

function wait(qc: QueryClient, run: Run): void {
  clearTimeout(run.timer)
  const left = Math.max(0, run.since + NOTES_WAIT_MS - Date.now())
  run.timer = setTimeout(() => {
    runs.delete(qc)
    if (!run.more) return
    read(qc, run.gone)
    begin(qc)
  }, Math.min(NOTES_QUIET_MS, left))
}

function begin(qc: QueryClient): void {
  const run: Run = { more: false, gone: false, since: Date.now() }
  runs.set(qc, run)
  wait(qc, run)
}

/** The first change is read at once. Those that follow closely are read together, once they stop. A note that has gone is to be out of the cache already. */
export function readNotesSoon(qc: QueryClient, gone: boolean): void {
  const run = runs.get(qc)
  if (!run) {
    read(qc, gone)
    return begin(qc)
  }
  run.more = true
  run.gone ||= gone
  // A read that is out was asked before this note went, and could put it back: it is dropped for the one that follows.
  if (gone) {
    void qc.cancelQueries({ queryKey: HUMAN_NOTES_KEY })
    void qc.cancelQueries({ queryKey: GLOBAL_SEARCH_KEY })
  }
  wait(qc, run)
}
