import { api, ApiError, type ProjectWire } from "./api"

export type { ProjectWire }

/* The project reads (specs/018-todo-projects/contracts/http.md). A board member's call is mapped onto their own
 * route by the member source (lib/member-source.ts). */
export const projectApi = {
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
