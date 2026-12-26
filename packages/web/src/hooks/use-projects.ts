import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { projectApi, type ProjectWire } from "@/lib/project-api"
import { useDepartments } from "./use-departments"

/** The projects the reader may read. Refetched on `company:changed` for a project or a department. */
export function useProjects(enabled = true) {
  return useQuery({ ...projectsQuery, enabled })
}

/** The options `useProjects` reads with, for a hook that must pass its own client. */
export const projectsQuery = { queryKey: ["projects"], queryFn: projectApi.list, staleTime: 60_000 }

const NO_PROJECTS: ProjectWire[] = []

/** The list, empty until it is read. */
export function useProjectList(enabled = true): ProjectWire[] {
  return useProjects(enabled).data ?? NO_PROJECTS
}

/** The department slugs and project refs there are, so a link's exact spelling is taken before the lower-cased one.
 *  Read only for a segment whose case could matter. `reading` until the lists have answered: till then the board is
 *  not the one to act on, since rewriting the address for the wrong one drops filters. `known` holds the segment as
 *  written meanwhile, and after a failed read where nothing names it lower-cased. */
export function useKnownBoards(segment: string | undefined): { known: ReadonlySet<string> | undefined; reading: boolean } {
  const mixed = segment !== undefined && segment !== segment.toLowerCase()
  const departments = useDepartments(mixed)
  const projects = useProjects(mixed)
  // `isFetched`, not `isPending`: a failed list is read again when the board mounts its own observer, and waiting on
  // that would unmount the board and ask again for ever.
  const answered = departments.isFetched && projects.isFetched
  const failed = !departments.data || !projects.data
  return useMemo(() => {
    if (!mixed) return { known: undefined, reading: false }
    const known = new Set([...(departments.data ?? []).map((row) => row.slug), ...(projects.data?.map((project) => project.ref) ?? [])])
    const named = known.has(segment)
    if (!named && (!answered || (failed && !known.has(segment.toLowerCase())))) known.add(segment)
    return { known, reading: !named && !answered }
  }, [mixed, segment, departments.data, projects.data, answered, failed])
}
