import { useCallback, useEffect, useRef, useState } from 'react'
import { prefetchLiveSessionSnapshot, readPrefetchedLiveSessionSnapshot } from '@/hooks/use-live-session'

export interface CommittedSelection {
  /** The session the ChatPane is mounted for. */
  committedId: string | null
  /** No pane may mount yet — a bare `/` has not decided which chat it opens. */
  awaitingOpen: boolean
  /**
   * Commit a selection at once, skipping the hold.
   *
   * The hold below is only worth paying while the outgoing transcript is on
   * screen; where it is not, holding preserves nothing and reveals the chat the
   * reader already left. Only the caller can see which it is.
   */
  commitWithoutHold: (sessionId: string) => void
  /**
   * The URL's selection while the pane is held on the chat before it (the hold below): null when the commit is
   * the URL's, ahead of it (`commitWithoutHold`), or there is nothing to hold. A layout that already holds this chat
   * shows it at once (use-split-working-set.ts): the hold is for a chat that has yet to be laid out.
   */
  heldId: string | null
}

/**
 * True while a bare `/` has not yet decided which chat it opens.
 *
 * Mirrors the guard in the page's `handleSessionsLoaded`: the most recent
 * session is auto-selected as soon as the list resolves, and react-router lands
 * that URL a frame late, so "sessions exist but nothing is selected" is still
 * an inbound selection rather than a request for the composer.
 */
export function isOpenSelectionInbound(state: {
  selectedId: string | null
  newChatIntent: boolean
  sessionsPending: boolean
  sessionCount: number
}): boolean {
  return !state.selectedId
    && !state.newChatIntent
    && (state.sessionsPending || state.sessionCount > 0)
}

/**
 * The beat a commit spends ahead of the URL.
 *
 * `commitWithoutHold` runs in the tap that starts a navigation, and react-router
 * wraps navigation in a transition — so for one beat `selectedId` still names
 * the chat the reader left. Anything reading the selection has to sit that beat
 * out, or it commits the pane straight back to that chat and undoes the open.
 * The record retires as soon as the URL moves, wherever it lands, so a
 * superseded navigation cannot strand the pane on a selection that never came.
 */
function useUrlOvertake(selectedId: string | null) {
  const selectedIdRef = useRef(selectedId)
  const overtakenRef = useRef<{ selectedId: string | null } | null>(null)
  // State as well as the ref, so the render that commits ahead of the URL already knows it is ahead; it retires
  // once the URL moves, as the ref does, so a later return to that selection is not read as still overtaken.
  const [overtakenAt, setOvertakenAt] = useState<{ selectedId: string | null } | null>(null)
  useEffect(() => {
    selectedIdRef.current = selectedId
    setOvertakenAt((at) => (at && at.selectedId !== selectedId ? null : at))
  }, [selectedId])
  const overtake = useCallback(() => {
    overtakenRef.current = { selectedId: selectedIdRef.current }
    setOvertakenAt(overtakenRef.current)
  }, [])
  /** True while the URL still names the selection the commit went past. */
  const awaitingUrl = useCallback(() => {
    if (!overtakenRef.current) return false
    if (overtakenRef.current.selectedId === selectedId) return true
    overtakenRef.current = null
    return false
  }, [selectedId])
  /** The commit went past the URL, which still names the selection it left. */
  const aheadOfUrl = overtakenAt !== null && overtakenAt.selectedId === selectedId
  return { overtake, awaitingUrl, aheadOfUrl }
}

/** What the pane is committed to; a commit the hold made also carries the chat committed before it. */
interface PaneCommit {
  id: string | null
  held?: string | null
}

/** A hold's commit for a chat the selection has since left. */
function heldPastSelection(commit: PaneCommit, selectedId: string | null): boolean {
  return commit.held !== undefined && commit.id !== selectedId
}

/** The chat the pane shows: a hold's commit for a chat the selection has since left stands in for the one before it. */
function shownChat(commit: PaneCommit | null, selectedId: string | null): string | null {
  if (!commit) return null
  return heldPastSelection(commit, selectedId) ? commit.held ?? null : commit.id
}

/** The selection the pane is holding for, while it still shows the chat it committed (not a commit ahead of the URL). */
function heldFor(committedId: string | null, selectedId: string | null, aheadOfUrl: boolean): string | null {
  return committedId !== null && selectedId !== null && committedId !== selectedId && !aheadOfUrl ? selectedId : null
}

function heldAndShown(commit: PaneCommit, selectedId: string | null): boolean {
  return commit.held !== undefined && commit.id === selectedId
}

/** Only a move between two sessions has a transcript worth holding: an uncommitted pane has nothing on screen, a
 *  composer has nothing to lose, and a destination already warm paints at once. */
function commitsAtOnce(commit: PaneCommit | null, selectedId: string): boolean {
  return !commit || commit.id === null || Boolean(readPrefetchedLiveSessionSnapshot(selectedId))
}

/**
 * The selection the PANE shows, which deliberately lags the URL.
 *
 * Two lags, one rule: never commit a pane that will immediately be replaced, or
 * that can only paint a spinner.
 *
 * - A bare `/` auto-selects the most recent session once the list resolves.
 *   Committing before that decision mounts the new-chat composer and then tears
 *   it straight back down — the flash the reader sees before the spinner.
 *   `awaitingOpen` withholds the mount until the selection is real.
 * - Switching to a session with no cached transcript mounts cold, which throws
 *   the reader's transcript away and blanks to a spinner. Warming the same
 *   snapshot cache the destination pane reads at mount lets it paint on its
 *   first commit, so the outgoing transcript is held instead of discarded. The
 *   hold runs until the destination can paint, with no deadline behind it: a
 *   timer that gives up mid-fetch commits a pane that has nothing but a spinner
 *   to show, which is the blank-then-spinner this lag exists to prevent. That
 *   hold assumes the outgoing transcript is on screen; where it is not, the
 *   caller says so with `commitWithoutHold` and there is no lag at all.
 *
 * Nothing lags out of a composer: the pane that just created a session adopts
 * that id in the same commit, and delaying it would strand the send.
 */
export function useCommittedSelection(
  selectedId: string | null,
  awaitingSelection: boolean,
): CommittedSelection {
  // `null` means nothing has been committed yet, which is distinct from having
  // committed the composer (`{ id: null }`).
  const [commit, setCommit] = useState<PaneCommit | null>(
    () => (awaitingSelection ? null : { id: selectedId }),
  )
  // A hold's warm-up can settle in the same batch as the selection moving on
  // (the cleanup that would cancel it runs only once that render commits): its
  // chat is no longer the selection, so the pane stays on the chat it showed.
  const committedId = shownChat(commit, selectedId)
  const { overtake, awaitingUrl, aheadOfUrl } = useUrlOvertake(selectedId)
  const commitWithoutHold = useCallback((sessionId: string) => {
    overtake()
    setCommit({ id: sessionId })
  }, [overtake])

  useEffect(() => {
    // Shown: what it held is no longer where a later move falls back to.
    if (commit && heldAndShown(commit, selectedId)) return setCommit({ id: commit.id })
    if (awaitingUrl()) return
    if (awaitingSelection) return
    if (commit && commit.id === selectedId) return
    if (selectedId === null || commitsAtOnce(commit, selectedId)) {
      setCommit({ id: selectedId })
      return
    }
    let cancelled = false
    const commitTarget = () => {
      if (!cancelled) setCommit({ id: selectedId, held: committedId })
    }
    const controller = new AbortController()
    // A failed warm still commits: the destination then takes the ordinary cold
    // path and reports the error itself, rather than stranding the reader on a
    // chat they navigated away from. Only an abort is silent, and an abort means
    // the selection moved on and a later effect owns the commit.
    void prefetchLiveSessionSnapshot(selectedId, controller.signal).then(commitTarget, commitTarget)
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [selectedId, awaitingSelection, commit, committedId, awaitingUrl])

  // Held, from the chat the pane shows (the fallback above included), not from the commit's own id.
  return { committedId, awaitingOpen: !commit, commitWithoutHold, heldId: awaitingSelection ? null : heldFor(committedId, selectedId, aheadOfUrl) }
}
