import { departmentTitleOf } from "@/lib/department-name"
import { useBoardsForSeries } from "../use-series"

export interface BoardOption { value: string; label: string; personal?: true }

const NONE: BoardOption[] = []

/**
 * The boards a repeating Todo may be made on: every one the calendar's owner may add Todos to. The gateway says which,
 * since the app's own lists leave out a board that has never held a Todo.
 */
export function useSeriesBoards(owner: string | undefined): BoardOption[] {
  const boards = useBoardsForSeries(owner).data
  return boards?.map((board) => ({ value: board.slug, label: departmentTitleOf(board, board.slug), ...(board.personal ? { personal: true as const } : {}) })) ?? NONE
}
