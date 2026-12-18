import { useCallback, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { usePrincipal } from '@/hooks/use-principal'
import { detachChild, reattachChild } from '@/lib/session-detach-api'
import { refreshDetachReads } from '@/lib/session-detach-cache'
import { patchDetachment } from '@/lib/session-detach-patch'
import type { RowDetach } from '@/components/chat/session-row-menu'
import type { Session } from '@/components/chat/session-signals'
import { detachRefusal, detachStates, type DetachState } from '@/components/chat/session-detach-state'

interface Change { parentId: string; childId: string; detach: boolean }

async function send({ parentId, childId, detach }: Change): Promise<string | null> {
  if (!detach) {
    await reattachChild(parentId, childId)
    return null
  }
  const { detached } = await detachChild(parentId, childId)
  return detached?.find((row) => row.childSessionId === childId)?.createdAt ?? new Date().toISOString()
}

export interface SessionDetach {
  /** Whether each session that reports to another is still heard by it. */
  states: ReadonlyMap<string, DetachState>
  /** The row menu's item for a session; undefined where there is nothing to detach from, or it is not this person's to change. */
  menuFor: (sessionId: string) => RowDetach | undefined
  /** The change that did not happen, and the row it was asked on. */
  refusal: { childId: string; message: string } | null
  dismissRefusal: () => void
  pending: boolean
}

/** Detach and re-attach for the rows of a session tree: each row acts on the session above it. A board member may do neither. */
export function useSessionDetach(sessions: readonly Session[]): SessionDetach {
  const qc = useQueryClient()
  const readOnly = usePrincipal()?.kind === 'member'
  const states = useMemo(() => detachStates(sessions), [sessions])
  const [refusal, setRefusal] = useState<SessionDetach['refusal']>(null)
  const { mutate, isPending } = useMutation({
    mutationFn: send,
    onMutate: () => setRefusal(null),
    onSuccess: (at, { parentId, childId }) => patchDetachment(qc, { parentId, childId, at }),
    onError: (error, { childId, detach }) => setRefusal({ childId, message: detachRefusal(error, detach) }),
    onSettled: () => refreshDetachReads(qc),
  })
  const menuFor = useCallback((childId: string): RowDetach | undefined => {
    const state = readOnly ? undefined : states.get(childId)
    if (!state) return undefined
    const detached = state.detached !== null
    return { detached, direct: state.direct, run: () => mutate({ parentId: state.parentId, childId, detach: !detached }) }
  }, [states, readOnly, mutate])
  return { states, menuFor, refusal, dismissRefusal: useCallback(() => setRefusal(null), []), pending: isPending }
}
