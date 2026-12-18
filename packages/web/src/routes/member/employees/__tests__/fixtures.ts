import type { MemberChatListWire, MemberChatWire } from "@/lib/accounts-api"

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
