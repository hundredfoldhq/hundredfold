import { api, ApiError, type ProjectWire } from "./api"

export type { ProjectWire }

/* The project reads and writes (specs/018-todo-projects/contracts/http.md). A board member's call is mapped onto their own
 * route by the member source (lib/member-source.ts). */
export const projectApi = {
  create: (...args: Parameters<typeof api.createProject>) => api.createProject(...args),
  update: (...args: Parameters<typeof api.updateProject>) => api.updateProject(...args),
  archive: (...args: Parameters<typeof api.archiveProject>) => api.archiveProject(...args),
  unarchive: (id: string) => api.unarchiveProject(id),
  async list(): Promise<ProjectWire[]> {
    try {
      return (await api.listProjects()).projects ?? []
    } catch (error) {
      // A gateway from before projects has no such route, which is an instance with none.
      if (error instanceof ApiError && error.status === 404) return []
      throw error
    }
  },
}
