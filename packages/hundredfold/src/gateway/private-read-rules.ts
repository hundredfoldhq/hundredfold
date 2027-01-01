/**
 * How private boards hold on every route the gateway serves (FR-073, FR-078). Each route literal is named here with
 * the rule its reads are held by, so a route cannot be added without deciding what a non-member gets from it: the
 * enumeration test (`private-read-rules.test.ts`) fails on one that is missing.
 */

export type ReadRule =
  /** One Todo, answered as unknown to a non-member (private-todo-gate.ts). */
  | "todo-gate"
  /** A list, search or feed of Todos, narrowed where it is queried. */
  | "todo-list"
  /** One session, answered as unknown to a non-member (private-session-gate.ts). */
  | "session-gate"
  /** A list or search of sessions, narrowed where it is queried. */
  | "session-list"
  /** One decision, answered as unknown to whoever may not read its Todo or chat (calendar/privacy/decision-access.ts). */
  | "decision-gate"
  /** A calendar, its hidden Todos read as busy time (calendar/privacy/calendar-replies.ts). */
  | "calendar"
  /** Rows naming a Todo or session the caller may not read are dropped from the reply (private-read-filter.ts). */
  | "pruned"
  /**
   * Project names, which are private content of their department (specs/018-todo-projects, FR-042): narrowed to what
   * the reader may read (projects-api.ts, departments-api.ts) and recorded against a session that is handed them.
   */
  | "projects"
  /**
   * Memory entries (specs/017-memory-stores): a private board's store is closed to everyone, and an entry's Todo, session
   * and project are named only to whoever may read them (memory/provenance.ts).
   */
  | "memory"
  /**
   * Names, counts, settings or the caller's own: nothing on a Todo or in a session. A private board is still named to nobody
   * who is not on it (private-board-hidden-owner.test.ts asks every one of these routes), but where the configuration names it:
   * `/api/config` and `/api/hooks` answer what is written there, which an owner reads to change it.
   */
  | "no-content"
  /** Stored files, by id or by a path in the instance: one in a chat is read by whoever may read a chat it is in, and is unknown to anyone else (calendar/privacy/file-access.ts). */
  | "file-gate"
  /** Notes, logs and app data, which the gateway cannot sort by board (docs/private-boards.md). */
  | "not-enforced"
  /** No GET is served under it. */
  | "write-only";

const rules = (rule: ReadRule, ...routes: string[]): Array<[string, ReadRule]> => routes.map((route) => [route, rule]);

export const READ_RULES: Readonly<Record<string, ReadRule>> = Object.fromEntries([
  ...rules("todo-gate",
    "/api/work-items/:id", "/api/work-items/:id/*", "/api/work-items/:id/attachments", "/api/work-items/:id/attachments/:aid",
    "/api/work-items/:id/comments", "/api/work-items/:id/comments/:cid", "/api/work-items/:id/deadline-fixes",
    "/api/work-items/:id/dispatch-config", "/api/work-items/:id/kept", "/api/work-items/:id/labels",
    "/api/work-items/:id/relations", "/api/work-items/:id/schedule", "/api/work-items/:id/sessions", "/api/work-items/:id/sprint",
    "/api/work-items/:id/tree"),
  ...rules("todo-list", "/api/work-items", "/api/work-items/trees", "/api/search/work-items",
    "/api/search/", "/api/search/global", "/api/search*", "/api/search/*"),
  ...rules("session-gate",
    "/api/sessions/", "/api/sessions/:id", "/api/sessions/:id/attachments", "/api/sessions/:id/children",
    "/api/sessions/:id/context", "/api/sessions/:id/context-usage", "/api/sessions/:id/files/:mode",
    "/api/sessions/:id/inspector", "/api/sessions/:id/messages", "/api/sessions/:id/queue", "/api/sessions/:id/queue*",
    "/api/sessions/:id/queue/:itemId", "/api/sessions/:id/scheduled-messages", "/api/sessions/:id/subagents/:agentId/transcript",
    "/api/sessions/:id/tool-details/:toolId", "/api/sessions/:id/transcript", "/api/sessions/:id/waits"),
  ...rules("session-list", "/api/sessions", "/api/search/sessions", "/api/search/messages", "/api/engine-limits", "/api/engine-limits*"),
  ...rules("decision-gate", "/api/decisions/:id"),
  ...rules("memory", "/api/memory/scope", "/api/memory/entries", "/api/memory/entries/:id", "/api/memory/stores",
    "/api/memory/activity", "/api/memory/status", "/api/memory/review"),
  ...rules("projects", "/api/projects", "/api/departments", "/api/departments/:slug"),
  ...rules("calendar", "/api/calendar/changes", "/api/calendar/runs", "/api/calendar/runs/:id", "/api/calendar/runs/:id/undo", "/api/calendar",
    "/api/calendar*", "/api/calendar/settings", "/api/calendar/series", "/api/calendar/notices/upcoming", "/api/calendar/planned"),
  ...rules("pruned",
    "/api/auto-dispatch", "/api/auto-dispatch*", "/api/auto-dispatch/sessions", "/api/board-walk", "/api/board-walk*",
    "/api/board-walk/ticks", "/api/callback-deliveries*", "/api/callback-deliveries/dead-letter", "/api/cron/:id/runs", "/api/cron/series",
    "/api/hooks*", "/api/work-grants", "/api/work-grants/history", "/api/hooks/runs", "/api/hooks/runs/", "/api/hooks/runs/:id"),
  ...rules("no-content",
    "/api/", "/api/*", "/api/auth*", "/api/auth/bootstrap", "/api/auth/devices", "/api/auth/devices/", "/api/auth/devices/*",
    "/api/auth/logout", "/api/auth/pair", "/api/auth/pairing-challenges", "/api/auth/pairing-codes", "/api/auth/state",
    "/api/boards*", "/api/engine-limits/boost", "/api/engine-limits/weekly-reset", "/api/engine-limits/dated-resets", "/api/engine-limits/dated-resets/:id", "/api/engine-limits/dated-resets/auto-use", "/api/boards/:department/employees", "/api/boards/personal", "/api/personal-employees*", "/api/personal-employees", "/api/personal-employees/:name", "/api/calendar/config", "/api/calendar/limits", "/api/calendar/operator-account", "/api/calendar/operator-account/closing", "/api/calendar/bring-over", "/api/calendar/planner", "/api/auto-dispatch/usage", "/api/calendar/google/callback", "/api/calendar/google/status", "/api/calendar/google*",
    "/api/config", "/api/connectors", "/api/connectors*", "/api/connectors/:id/qr", "/api/cost/report", "/api/cron",
    "/api/cron*", "/api/cron/:id",
    "/api/engines", "/api/engines*", "/api/fallback-chains", "/api/fallback-chains*", "/api/fallback-preview",
    "/api/features", "/api/heartbeats", "/api/heartbeats/:id", "/api/hooks", "/api/instances", "/api/instances*", "/api/labels",
    "/api/labels*", "/api/notices*", "/api/notices/plugins-removed", "/api/onboarding", "/api/org", "/api/org*", "/api/org/employees/:name", "/api/pins", "/api/pins*",
    "/api/pins/:key", "/api/remote-mcp", "/api/skills", "/api/skills*", "/api/skills/:name", "/api/sprints",
    "/api/sprints*", "/api/sprints/:id", "/api/status", "/api/usage/analytics", "/api/terminals", "/api/terminals*", "/api/terminals/hosts",
    "/api/voice*", "/api/voice/*", "/api/voice/config", "/api/work-grants*"),
  ...rules("file-gate", "/api/files", "/api/files*", "/api/files/", "/api/files/:id", "/api/files/:id/meta", "/api/files/probe", "/api/files/read", "/api/knowledge/read"),
  ...rules("not-enforced",
    "/api/knowledge/search",
    "/api/logs", "/api/logs/tail", "/api/notes", "/api/notes/read",
    "/api/apps", "/api/apps*", "/api/apps/:id", "/api/apps/:id/assets/*", "/api/apps/:id/client.js", "/api/apps/:id/icon.svg", "/api/apps/:id/settings", "/api/apps/:id/shared/:key", "/api/apps/:id/timers",
    "/api/apps/:id/webhooks", "/api/apps/:id/webhooks/:name/calls", "/api/apps/:id/webhooks/:name/calls/:callId"),
  ...rules("write-only",
    "/api/memory/recall", "/api/memory/adopt", "/api/memory/reindex", "/api/memory/entries/:id/archive",
    "/api/memory/moves", "/api/memory/review/decide", "/api/memory/suggestions",
    "/api/memory/entries/:id/restore", "/api/memory/entries/:id/pin", "/api/memory/entries/:id/move",
    "/api/board-walk/tick", "/api/board-walk/turn/", "/api/boards", "/api/boards/:department/employees/:employee",
    "/api/calendar/run-turn/context", "/api/calendar/run-turn/submit",
    "/api/calendar/blocks", "/api/calendar/blocks/:id",
    "/api/calendar/busy", "/api/calendar/busy/:id", "/api/calendar/changes/seen", "/api/calendar/changes/:id/undo", "/api/calendar/day-load/:date/defer",
    "/api/calendar/google/finish", "/api/calendar/google/start",
    "/api/calendar/events/:calendarId/:eventId", "/api/calendar/events/:calendarId/:eventId/todo", "/api/calendar/google", "/api/calendar/google/sync", "/api/calendar/google/disconnect", "/api/calendar/overrides/:date",
    "/api/calendar/replan-from-now", "/api/calendar/schedules/:id", "/api/calendar/time-off",
    "/api/calendar/series/:id", "/api/calendar/occurrences/:todoId/skip",
    "/api/callback-deliveries/:id/requeue", "/api/compactions", "/api/connectors/:name/send", "/api/connectors/reload",
    "/api/cron/:id/trigger", "/api/delegations", "/api/departments/:slug/archive", "/api/departments/:slug/unarchive",
    "/api/decisions", "/api/decisions/:id/answer", "/api/decisions/:id/withdraw",
    "/api/engine-limits/refresh", "/api/engine-limits/logins/retry", "/api/engines/refresh", "/api/engines/held-check/retry", "/api/hooks/:name/enabled", "/api/instances/:id/start",
    "/api/apps/:id/call/:fn", "/api/apps/:id/data", "/api/apps/:id/enabled", "/api/apps/:id/reveal", "/api/apps/:id/webhooks/:name/rotate",
    "/api/internal/hook", "/api/internal/held/tools-served",
    "/api/sessions/:id/archive", "/api/sessions/:id/compact", "/api/sessions/:id/detach", "/api/sessions/:id/duplicate",
    "/api/sessions/:id/message", "/api/sessions/:id/queue/:itemId/send-now", "/api/sessions/:id/queue/pause",
    "/api/sessions/:id/queue/resume", "/api/sessions/:id/queue/send-now", "/api/sessions/:id/reattach",
    "/api/sessions/:id/reset", "/api/sessions/:id/stop", "/api/sessions/:id/unarchive", "/api/sessions/bulk-delete",
    "/api/departments/:slug/projects", "/api/projects/:id", "/api/projects/:id/archive", "/api/projects/:id/unarchive",
    "/api/skills/:name/copy",
    "/api/scheduled-messages/:id", "/api/scheduled-messages/:id/send",
    "/api/sprints/:id/:action", "/api/sprints/:id/complete", "/api/sprints/:id/start", "/api/system/restart", "/api/tts",
    "/api/voice/end", "/api/voice/install", "/api/voice/transcribe", "/api/work-items/archive-done-sessions",
    "/api/work-items/:id/archive", "/api/work-items/:id/assign",
    "/api/work-items/:id/department", "/api/work-items/:id/dispatch", "/api/work-items/:id/dispatch-schedule", "/api/work-items/:id/parent",
    "/api/work-items/:id/sessions/:sessionId/detach", "/api/work-items/:id/sessions/:sessionId/reattach",
    "/api/work-items/:id/status",
    "/api/work-grants/:host/:id/cancel", "/api/work-grants/hosts/:host/check"),
]);
