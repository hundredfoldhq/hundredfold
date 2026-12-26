import { useProjects } from "@/hooks/use-projects"
import type { BoardId } from "./board-route"

/** The project a board's link names. One the reader may not read is told like one that does not exist. */
export function useProjectBoard(board: BoardId) {
  const ref = board.kind === "project" ? board.ref : null
  const projects = useProjects(ref !== null)
  const project = ref === null ? undefined : projects.data?.find((entry) => entry.ref === ref)
  return {
    project,
    /** The board's Todos can be asked for. Should the list not load, the gateway says whether there is such a board. */
    ready: ref === null || project !== undefined || projects.isError,
    missing: ref !== null && !project && projects.data !== undefined && !projects.isFetching,
  }
}
