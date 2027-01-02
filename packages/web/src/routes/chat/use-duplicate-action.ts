import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useDuplicateSession } from '@/hooks/use-sessions'
import { raiseNotice } from '@/lib/notices'
import { queryKeys } from '@/lib/query-keys'

export interface DuplicatedSession {
  id?: string
  title?: string
  employee?: string
}

/** Duplicating a chat from its menu. `opened` shows the copy, in whatever way the caller shows a chat. */
export function useDuplicateAction(opened: (copy: DuplicatedSession & { id: string }) => void) {
  const mutation = useDuplicateSession()
  const qc = useQueryClient()
  const duplicate = useCallback(async (id: string) => {
    try {
      const copy = await mutation.mutateAsync(id) as DuplicatedSession
      if (!copy?.id) return
      opened({ ...copy, id: copy.id })
      void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    } catch (err) {
      raiseNotice({ level: 'error', title: 'Duplicate failed', description: err instanceof Error ? err.message : 'Unknown error' })
    }
  }, [mutation, opened, qc])
  return { duplicate, pending: mutation.isPending }
}
