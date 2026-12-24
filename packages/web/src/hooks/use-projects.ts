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
 *  Read only for a segment whose case could matter. */
export function useKnownBoards(segment: string | undefined): ReadonlySet<string> | undefined {
  const mixed = segment !== undefined && segment !== segment.toLowerCase()
  const departments = useDepartments(mixed)
  const projects = useProjectList(mixed)
  return useMemo(
    () => (mixed ? new Set([...(departments.data ?? []).map((row) => row.slug), ...projects.map((project) => project.ref)]) : undefined),
    [mixed, departments.data, projects],
  )
}
