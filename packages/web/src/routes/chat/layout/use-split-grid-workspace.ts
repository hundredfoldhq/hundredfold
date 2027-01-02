import { useChatGridState } from '../use-chat-grid-state'
import { useGridPickerPane } from '../use-grid-picker-pane'
import { routeChatShown, useSplitWorkingSet } from './use-split-working-set'

/** The chat grid's state, its "Open chat" picker and the split layout that owns the working set. */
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
  return { workingSet, gridPicker, gridState }
}
