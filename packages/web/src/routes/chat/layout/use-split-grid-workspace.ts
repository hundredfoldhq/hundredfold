import { useCallback } from 'react'
import { useChatGridState } from '../use-chat-grid-state'
import { useGridPickerPane } from '../use-grid-picker-pane'
import { routeChatShown, useSplitWorkingSet } from './use-split-working-set'

/** use-chat-grid-workspace.ts with the split layout owning the working set. */
export function useSplitGridWorkspace(
  committedId: string | null,
  sessions: Array<{ id?: unknown }> | undefined,
  heldId: string | null = null,
) {
  const workingSet = useSplitWorkingSet(committedId, sessions, heldId)
  const gridPicker = useGridPickerPane()
  const gridState = useChatGridState({
    // The grid puts the route's chat in the focused slot: the URL's own while the pane is held, when it is a tab already.
    committedId: routeChatShown(workingSet.split.layout, committedId, heldId),
    workingSet: workingSet.state,
    pickerOpen: Boolean(gridPicker.paneKey),
    layout: workingSet.split.layout,
  })
  // As upstream: on a phone the picker is the whole grid and nothing inside it can close it,
  // so every navigation away has to release it (use-chat-grid-workspace.ts).
  const closePicker = gridPicker.close
  const { mobile } = gridState.viewport
  const releaseMobilePicker = useCallback(() => {
    if (mobile) closePicker()
  }, [closePicker, mobile])
  return { workingSet, gridPicker, gridState, releaseMobilePicker }
}
