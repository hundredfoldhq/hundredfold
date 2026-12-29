import { useCallback, useEffect, useState } from 'react'
import { readEmptyWorkspace, writeEmptyWorkspace } from './layout/empty-workspace'

const storage = (): Storage | null => (typeof window === 'undefined' ? null : window.localStorage)

interface EmptyWorkspaceInput {
  /** Whether the layout as shown holds no pane. */
  layoutEmpty: boolean
  /** Whether the stored layout has loaded: until it has, an empty layout only says nothing has been read yet. */
  hydrated: boolean
  /** The chat the route names. */
  selectedId: string | null
  /** The chat the pane still holds: it lets go of a chat a beat after the route has (selection-commit.ts). */
  committedId: string | null
  /** A wide window; a phone has no empty workspace (its chat list is its empty state). */
  wide: boolean
}

export interface EmptyWorkspace {
  /** The empty workspace is what the page shows: the operator closed the last tab and has opened nothing since. */
  active: boolean
  /** Whether the stored mark wants the empty workspace but the layout has yet to load: the page draws nothing meanwhile. */
  pending: boolean
  /** The last tab closed: from now the page shows the empty workspace, and a reload keeps it. `leftChatId` is the
   *  chat the route was on, still named for the moment the address takes to leave it. */
  enter: (leftChatId: string | null) => void
}

/** What the route, the pane and the layout say about a marked empty workspace, given the chat the close left behind. */
export interface EmptyWorkspaceFacts {
  /** The route and the pane have not both let go of the chat that closed yet. */
  stale: boolean
  /** The route names a chat other than the one that closed: one was chosen. */
  onChosenChat: boolean
  /** A pane exists again (a new chat's tab, the Todos board, a reopened tab) with the route and the pane on no chat. */
  reopened: boolean
}

export function emptyWorkspaceFacts({ layoutEmpty, hydrated, selectedId, committedId }: Omit<EmptyWorkspaceInput, 'wide'>, left: string | null): EmptyWorkspaceFacts {
  const stale = left !== null && (selectedId === left || committedId === left)
  const onChosenChat = selectedId !== null && selectedId !== left
  const reopened = hydrated && !layoutEmpty && selectedId === null && committedId === null && !stale
  return { stale, onChosenChat, reopened }
}

/**
 * The empty workspace (layout/empty-workspace.ts): a mark the page sets when the operator closes the last tab, and that
 * ends the moment a pane exists again with the route on no chat (a new chat tab, the Todos board, a reopened tab). A chat
 * opened from the list ends it by the route naming that chat. The route still names the chat that was just closed for the
 * beat the navigation off it takes, and the layout as shown still holds it: that beat is the empty workspace already.
 */
export function useEmptyWorkspace({ layoutEmpty, hydrated, selectedId, committedId, wide }: EmptyWorkspaceInput): EmptyWorkspace {
  const [marked, setMarked] = useState(() => wide && readEmptyWorkspace(storage()))
  const [left, setLeft] = useState<string | null>(null)

  const enter = useCallback((leftChatId: string | null) => {
    writeEmptyWorkspace(storage(), true)
    setLeft(leftChatId)
    setMarked(true)
  }, [])

  // The route and the pane have both let go of the chat that closed: from here a chat either names was chosen.
  const { stale, onChosenChat, reopened } = emptyWorkspaceFacts({ layoutEmpty, hydrated, selectedId, committedId }, left)
  useEffect(() => { if (left !== null && !stale) setLeft(null) }, [left, stale])

  // Anything that is on the page again ends it: the route on a chat that was not the one closed, or a pane.
  const ends = onChosenChat || reopened
  useEffect(() => {
    if (!marked || !ends) return
    writeEmptyWorkspace(storage(), false)
    setMarked(false)
  }, [marked, ends])

  const holdsEmpty = marked && wide && !onChosenChat && (layoutEmpty || stale)
  return { active: holdsEmpty && hydrated, pending: holdsEmpty && !hydrated, enter }
}
