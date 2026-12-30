/* Words this page holds outside the gateway's answers: unsaved edits, and how the last changes and Review decisions went,
 * which quote their entries. They go with the right to read the entry's store. */
import { dropEdits } from "./edit-draft"
import { dropOutcomes } from "./outcomes"
import { dropReview } from "./review/state"

export function forgetStores(viewer: string, lost: (store: string) => boolean): void {
  dropEdits(viewer, lost)
  dropOutcomes(viewer, lost)
  dropReview(viewer, lost)
}
