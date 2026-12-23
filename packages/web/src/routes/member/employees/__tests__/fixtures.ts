import type { MemberChatListWire, MemberChatWire, MemberEmployeesWire, MemberOwnEmployeeWire } from "@/lib/accounts-api"

/* Made-up people, employees and Todos for the member's employee screens. Nothing here is real, and no id has a project's prefix. */

export const chat = (over: Partial<MemberChatWire> & { id: string }): MemberChatWire => ({
  employee: "sams-planner", employeeName: "Sam's planner", engine: "claude", model: "sonnet", createdAt: "2026-12-10T09:00:00.000Z", title: "Plan the week",
  status: "idle", lastActivity: "2026-12-10T10:00:00.000Z", archived: false, stopped: null, closed: false, kind: "chat", ...over,
})

export const listOf = (over: Partial<MemberChatListWire> = {}): MemberChatListWire => ({
  chats: [], hasMore: false, next: null, mayMakeEmployees: false,
  employees: [{ name: "sams-planner", displayName: "Sam's planner", engine: "claude", model: "sonnet" }],
  ...over,
})

export const own = (over: Partial<MemberOwnEmployeeWire> = {}): MemberOwnEmployeeWire => ({
  name: "sams-planner", displayName: "Sam's planner", persona: "Plans my week.", engine: "claude", model: "sonnet", ...over,
})

/** What `GET /api/member/employees` says: one employee, not allowed to make another, with nothing to pick from. */
export const standingOf = (over: Partial<MemberEmployeesWire> = {}): MemberEmployeesWire => ({
  employees: [own()], mayMakeEmployees: false, max: 10, choices: { engines: [] },
  makeRefusal: { code: "employees_not_allowed", message: "Your owners have not allowed assistants for you yet. Ask one of them to turn them on." }, ...over,
})

export const ALLOWED: Pick<MemberEmployeesWire, "mayMakeEmployees" | "choices"> = {
  mayMakeEmployees: true, choices: { engines: [{ engine: "claude", models: ["sonnet", "opus"] }, { engine: "opencode", models: ["gpt-5"] }] },
}
