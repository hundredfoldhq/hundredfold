/** The skills slice of the `api` object. Split out of api.ts, which is at its size baseline. */

export interface SkillsHttp {
  get: <T>(path: string) => Promise<T>
  post: <T>(path: string, body?: unknown) => Promise<T>
  put: <T>(path: string, body?: unknown) => Promise<T>
  del: <T>(path: string) => Promise<T>
}

export interface SkillDocument {
  name: string
  content: string
  /** Replaced at every gateway start, so it can be copied but not changed. Absent from older gateways. */
  shipped?: boolean
}

const skill = (name: string) => `/api/skills/${encodeURIComponent(name)}`

export function createSkillsApi({ get, post, put, del }: SkillsHttp) {
  return {
    getSkills: () => get<{ name: string; description?: string }[]>("/api/skills"),
    getSkill: (name: string) => get<SkillDocument>(skill(name)),
    updateSkill: (name: string, content: string) => put<{ status: string }>(skill(name), { content }),
    copySkill: (source: string, name: string) => post<{ status: string; name: string }>(`${skill(source)}/copy`, { name }),
    removeSkill: (name: string) => del<{ status: string }>(skill(name)),
  }
}
