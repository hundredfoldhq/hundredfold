/**
 * Every path the gateway names, in one of three groups, each with why (specs/025-notes-canvas, T070). The paths themselves
 * are read from the source (access-inventory.ts): this file only says what is expected of each, and a path that is not
 * here fails the access test.
 *
 * A path is written without its parameters' names: `/api/sessions/:`.
 *
 * To add a route: put it under the reason that is true of it. `checked` routes must hand the planted words or a chat to
 * somebody who may read them; `nothing` routes are asked and searched in the same way, with no such proof; `unasked` ones
 * are not asked at all, and their reason says what goes unseen.
 */

export type Group = "checked" | "nothing" | "unasked";

export interface RouteEntry { group: Group; why: string }

const because = (why: string, routes: string): Array<[string, string]> => routes.trim().split(/\s+/).map((route) => [route, why]);

const list = (group: Group, why: string, routes: string): Array<[string, RouteEntry]> =>
  routes.trim().split(/\s+/).map((route) => [route, { group, why }]);

/** Answers, or changes, what a chat holds: somebody who may read the note gets it from here. */
const CHECKED: Array<[string, RouteEntry]> = [
  ...list("checked", "one chat, behind the session gate", `
    /api/sessions/: /api/sessions/:/children /api/sessions/:/context /api/sessions/:/inspector
    /api/sessions/:/messages /api/sessions/:/queue /api/sessions/:/scheduled-messages
    /api/sessions/:/tool-details/: /api/sessions/:/transcript /api/sessions/:/waits /api/sessions/:/files/:`),
  ...list("checked", "what is written into one chat, or done to it", `
    /api/sessions/:/message /api/sessions/:/attachments /api/sessions/:/duplicate /api/sessions/:/archive
    /api/sessions/:/unarchive /api/sessions/:/stop /api/sessions/:/reset /api/sessions/:/queue/: /api/sessions/:/queue/pause
    /api/sessions/:/queue/resume /api/sessions/bulk-delete /api/scheduled-messages/:`),
  ...list("checked", "lists and searches of chats, narrowed where they are queried", `
    /api/sessions /api/search/global /api/search/messages /api/search/sessions /api/auto-dispatch/sessions`),
  ...list("checked", "a record that names the chat it is about", `
    /api/work-items/:/sessions /api/decisions/: /api/cron/:/runs /api/callback-deliveries/dead-letter /api/hooks/runs`),
  ...list("checked", "a note's pictures and files, for who may read the note and, to add one, who may edit it", `
    /api/human-notes/:/files /api/human-notes/:/files/:`),
  ...list("checked", "a person's notes: the list, one note, and what its owner does to it, each answering with the note", `
    /api/human-notes /api/human-notes/: /api/human-notes/:/restore /api/human-notes/:/access /api/human-notes/:/people/:`),
  ...list("checked", "a note's changes, which name a chat to somebody who may open it, and a copy of the note", `
    /api/human-notes/:/changes /api/human-notes/:/copy`),
  ...list("checked", "an earlier version of a note as text, for who may read that much of it", `
    /api/human-notes/:/versions/:`),
  ...list("checked", "a note as a download, its words and pictures, for who may read it", `
    /api/human-notes/:/export`),
  ...list("checked", "the shared file store: a file is read by whoever may read a chat that holds it", `
    /api/files /api/files/: /api/files/:/meta /api/files/read`),
  ...list("checked", "a board member's own chats", `
    /api/member/chats /api/member/chats/:`),
];

/** The live connections. */
const SOCKETS: Array<[string, RouteEntry]> = [
  ...list("checked", "every frame a person's socket is sent is searched", `/ws`),
  ...list("nothing", "a chat's terminal and voice sockets: each person opens them for every marked chat", `/ws/pty/: /ws/voice/:`),
  ...list("nothing", "a person's note, live: asked by a test of its own, of every note, with its words shown to who may read them", `/ws/human-notes/:`),
];

/** Asked and searched like any other. Nothing here is meant to give out a word or a chat, so nothing has to. */
const NOTHING: Array<[string, RouteEntry]> = [
  ...list("nothing", "one chat, behind the session gate, with nothing planted for it to hand over", `
    /api/sessions/:/context-usage /api/sessions/:/subagents/:/transcript`),
  ...list("nothing", "Todos, which a note marks none of: a chat on one is named by id at most", `
    /api/work-items /api/work-items/: /api/work-items/trees /api/search/work-items /api/work-items/:/archive /api/work-items/:/assign
    /api/work-items/:/attachments /api/work-items/:/attachments/: /api/work-items/:/comments /api/work-items/:/comments/:
    /api/work-items/:/deadline-fixes /api/work-items/:/department /api/work-items/:/dispatch /api/work-items/:/dispatch-config
    /api/work-items/:/dispatch-schedule /api/work-items/:/kept /api/work-items/:/labels /api/work-items/:/parent
    /api/work-items/:/relations /api/work-items/:/schedule /api/work-items/:/sessions/:/detach
    /api/work-items/:/sessions/:/reattach /api/work-items/:/sprint /api/work-items/:/status /api/work-items/:/tree
    /api/work-items/archive-done-sessions /api/sprints /api/sprints/: /api/sprints/:/complete /api/sprints/:/start /api/labels`),
  ...list("nothing", "starting or steering work: the answer is checked, and what it does to the planted chats", `
    /api/delegations /api/compactions /api/heartbeats /api/heartbeats/: /api/decisions /api/decisions/:/answer
    /api/decisions/:/withdraw /api/sessions/:/compact /api/sessions/:/detach /api/sessions/:/reattach
    /api/sessions/:/queue/:/send-now /api/sessions/:/queue/send-now /api/scheduled-messages/:/send /api/callback-deliveries/:/requeue
    /api/terminals /api/terminals/hosts`),
  ...list("nothing", "what a copy of an agents' note would look like, made of that file alone and of no person's note", `
    /api/human-notes/preview`),
  ...list("nothing", "a press on Start for a custom app in a note, which answers with nothing", `
    /api/human-notes/:/app-starts`),
  ...list("nothing", "stopping an agent in a note, which answers with the agents stopped there and no word of it", `
    /api/human-notes/:/stops/:`),
  ...list("nothing", "a note's versions, taking a change back, restoring and dismissing: ids and times, and no word of it", `
    /api/human-notes/:/versions /api/human-notes/:/changes/:/undo /api/human-notes/:/versions/:/restore /api/human-notes/:/unplaced/:`),
  ...list("nothing", "who a note is shared with and could be, by name, for its owner alone", `
    /api/human-notes/:/people`),
  ...list("nothing", "names, counts and settings of the instance", `
    /api/status /api/features /api/config /api/onboarding /api/engines /api/engine-limits /api/engine-limits/boost
    /api/engine-limits/dated-resets /api/engine-limits/dated-resets/: /api/engine-limits/dated-resets/auto-use
    /api/engine-limits/weekly-reset /api/fallback-chains /api/fallback-preview /api/remote-mcp /api/connectors /api/connectors/:/qr
    /api/connectors/:/send /api/notices/plugins-removed /api/pins /api/pins/: /api/voice/config /api/voice/end /api/tts
    /api/usage/analytics /api/cost/report /api/work-grants /api/work-grants/history /api/instances`),
  ...list("nothing", "the company: employees, departments, projects, boards and skills", `
    /api/org /api/org/employees/: /api/departments /api/departments/: /api/departments/:/archive /api/departments/:/unarchive
    /api/departments/:/projects /api/projects /api/projects/: /api/projects/:/archive /api/projects/:/unarchive /api/boards
    /api/boards/personal /api/boards/:/employees /api/boards/:/employees/: /api/personal-employees /api/personal-employees/:
    /api/skills /api/skills/:`),
  ...list("nothing", "accounts and sign-in", `
    /api/auth/state /api/auth/bootstrap /api/auth/devices /api/auth/devices/ /api/auth/pair /api/auth/pairing-challenges
    /api/auth/pairing-codes /api/auth/login /api/auth/invites/accept /api/auth/invites/inspect /api/auth/resets/complete
    /api/auth/resets/inspect /api/account/setup /api/account/time-zone /api/people /api/people/: /api/people/:/employee-allowance
    /api/people/:/employee-chats /api/people/:/employee-chats/:/stop /api/people/:/employee-chats/stop /api/people/:/reset-link
    /api/people/invites /api/people/invites/: /api/boards/:/invites /api/boards/:/invites/: /api/boards/:/members
    /api/boards/:/members/:`),
  ...list("nothing", "scheduled work, hooks and the board walk, which quote Todos and settings and no chat", `
    /api/cron /api/cron/: /api/cron/:/trigger /api/cron/series /api/hooks /api/hooks/:/enabled /api/hooks/runs/:
    /api/board-walk /api/board-walk/ticks /api/board-walk/turn/: /api/auto-dispatch /api/auto-dispatch/usage
    /api/internal/held/tools-served /api/internal/hook`),
  ...list("nothing", "taking a text on, which shows the operator the words of jobs, hooks and Todos, and no word of a note or a chat", `
    /api/instruction-authors /api/instruction-authors/todo/: /api/instruction-authors/:/:/own`),
  ...list("nothing", "the calendar, which holds Todos, busy time and its runs' records", `
    /api/calendar /api/calendar/blocks /api/calendar/blocks/: /api/calendar/bring-over /api/calendar/busy /api/calendar/busy/:
    /api/calendar/changes /api/calendar/changes/:/undo /api/calendar/changes/seen /api/calendar/config
    /api/calendar/day-load/:/defer /api/calendar/limits /api/calendar/notices/upcoming /api/calendar/occurrences/:/skip
    /api/calendar/operator-account /api/calendar/operator-account/closing /api/calendar/overrides/: /api/calendar/planned
    /api/calendar/planner /api/calendar/replan-from-now /api/calendar/run-turn/context /api/calendar/run-turn/submit
    /api/calendar/runs /api/calendar/runs/: /api/calendar/runs/:/undo /api/calendar/schedules/: /api/calendar/series
    /api/calendar/series/: /api/calendar/settings /api/calendar/time-off /api/calendar/events/:/:
    /api/calendar/events/:/:/todo /api/calendar/google/status`),
  ...list("nothing", "a board member's own app: their boards, Todos, employees and account", `
    /api/member/boards /api/member/boards/:/employees /api/member/boards/:/employees/: /api/member/boards/:/invites
    /api/member/boards/:/invites/: /api/member/boards/:/members /api/member/boards/:/members/: /api/member/boards/:/moved
    /api/member/boards/:/privacy /api/member/boards/:/projects /api/member/boards/:/todos /api/member/boards/personal
    /api/member/chats/:/archive /api/member/chats/:/message /api/member/chats/:/stop /api/member/decisions/:/answer
    /api/member/employee-allowance /api/member/employees /api/member/employees/: /api/member/me /api/member/people
    /api/member/projects /api/member/projects/: /api/member/projects/:/archive /api/member/projects/:/unarchive
    /api/member/time-zone /api/member/todos/: /api/member/todos/:/assign /api/member/todos/:/attachments
    /api/member/todos/:/attachments/: /api/member/todos/:/comments /api/member/todos/:/comments/:
    /api/member/todos/:/deadline-fixes /api/member/todos/:/person /api/member/todos/:/project /api/member/todos/:/schedule
    /api/member/todos/:/start /api/member/todos/:/status /api/member/todos/:/tree`),
  ...list("nothing", "whether a file's path would open: one of a chat kept from the reader answers as one that is not there", `/api/files/probe`),
  ...list("nothing", "agents' memory, which a chat that has read a note cannot save to (routes.ts); an entry names its chat only to whoever may read that chat (provenance.ts)", `
    /api/memory/activity /api/memory/adopt /api/memory/entries /api/memory/entries/: /api/memory/entries/:/archive
    /api/memory/entries/:/move /api/memory/entries/:/pin /api/memory/entries/:/restore /api/memory/recall /api/memory/reindex
    /api/memory/scope /api/memory/status /api/memory/stores`),
  ...list("nothing", "the start of the addresses under memory, each of which is listed", `/api/memory/ /api/member/memory/`),
  ...list("nothing", "what the log writes in place of a webhook's secret address", `/hooks/…`),
  ...list("nothing", "agent notes and knowledge files, which no human note is kept in (FR-012)", `
    /api/notes /api/notes/read /api/knowledge/read /api/knowledge/search`),
  ...list("nothing", "answers before the gateway's sign-in: the remote connector's door, app links and webhooks", `
    /mcp /.well-known/oauth-protected-resource /.well-known/oauth-protected-resource/mcp
    /.well-known/apple-app-site-association /.well-known/assetlinks.json`),
];

/** Not asked. */
const UNASKED: Array<[string, RouteEntry]> = [
  ...list("unasked", "the log is not sorted by reader and instance owners can open it (docs/private-boards.md): an accepted limit. What is checked is that no planted word or title is written to it, and that a person who is not an owner is refused it", `
    /api/logs /api/logs/tail`),
  ...list("unasked", "a webhook's secret address: none is made here, and it takes what an outside service sends", `/hooks/`),
  ...list("unasked", "custom apps: none is installed here, and an app reaches no human note", `
    /api/apps/:/shared
    /api/apps /api/apps/: /api/apps/:/assets/* /api/apps/:/call/: /api/apps/:/client.js /api/apps/:/data /api/apps/:/enabled
    /api/apps/:/icon.svg /api/apps/:/reveal /api/apps/:/settings /api/apps/:/shared/: /api/apps/:/timers /api/apps/:/webhooks
    /api/apps/:/webhooks/:/calls /api/apps/:/webhooks/:/calls/: /api/apps/:/webhooks/:/rotate`),
  ...list("unasked", "it restarts the gateway, starts another, or calls a service outside it", `
    /api/system/restart /api/instances/:/start /api/connectors/reload /api/engines/refresh /api/engines/held-check/retry
    /api/engine-limits/refresh /api/engine-limits/logins/retry /api/voice/install /api/voice/transcribe
    /api/skills/:/copy /api/work-grants/:/:/cancel /api/work-grants/hosts/:/check /api/board-walk/tick
    /api/calendar/google/callback /api/calendar/google/disconnect /api/calendar/google/finish /api/calendar/google/start
    /api/calendar/google/sync /api/calendar/google`),
  ...list("unasked", "it would sign the asker out or change their password, and every later answer to them would prove nothing", `
    /api/auth/logout /api/auth/devices/* /api/account/password /api/member/password /api/member/sessions /api/member/sessions/:
    /api/people/:/sessions /api/people/:/sessions/:`),
  ...list("unasked", "not a route of its own: a prefix a table is written with, whose routes are each listed", `
    /api/ /api/: /api/* /api/apps* /api/auth* /api/auto-dispatch* /api/board-walk* /api/board-walk/turn/ /api/boards* /api/calendar*
    /api/calendar/google* /api/calendar/run-turn /api/callback-deliveries* /api/connectors* /api/cron* /api/engine-limits*
    /api/engines* /api/fallback-chains* /api/files* /api/files/ /api/hooks* /api/hooks/runs/ /api/instances* /api/labels* /api/member/ /api/notices*
    /api/org* /api/personal-employees* /api/pins* /api/search* /api/search/ /api/search/* /api/sessions/
    /api/sessions/:/queue* /api/skills* /api/sprints* /api/sprints/:/: /api/terminals* /api/voice* /api/voice/*
    /api/work-grants* /api/work-items/:/* /hooks`),
  ...list("unasked", "not a route of its own: the start of the terminal's socket address, which is listed", `/ws/pty/`),
  ...list("unasked", "a path the gateway asks of an engine's own server, and does not serve", `
    /api/agent /api/event /api/info /api/mcp /api/model /api/model/default /api/plugin /api/session /api/session/:
    /api/session/active /api/skill`),
];

export const ROUTES: ReadonlyMap<string, RouteEntry> = new Map([...CHECKED, ...SOCKETS, ...NOTHING, ...UNASKED]);
/** Listed more than once, which would let the later reason stand for the earlier one unnoticed. */
export const LISTED_TWICE: readonly string[] = [...CHECKED, ...SOCKETS, ...NOTHING, ...UNASKED].map(([route]) => route)
  .filter((route, at, all) => all.indexOf(route) !== at);

/** A route as it is written here: no query, and no parameter's name. */
export const canonical = (path: string): string => path.split("?")[0]!
  .replace(/([^/:]):x(?=\/|$)/g, "$1").replace(/(:x)+$/g, ":x").replace(/:[A-Za-z]+/g, ":");

/**
 * Where a chat's id may come back to somebody who is refused the chat: a record of work keeps the id of the chat that did
 * it, and an id there hands over nothing of it (private-mark-recorder.ts). Its words and title are still searched for.
 */
export const ID_IS_A_REFERENCE: ReadonlySet<string> = new Set([
  "/api/work-items", "/api/work-items/:", "/api/work-items/:/sessions", "/api/cron", "/api/calendar/runs/:",
  // What a chat waits on lists a child that is not the asker's to read by its id, state and times, with no title, agent or
  // Todo (session-waits.ts).
  "/api/sessions/:/waits",
  // Owners are told what a member's chats cost and which employee ran, each by its id, and never a title or a word (run-sessions.ts).
  "/api/people/:/employee-chats",
]);

/** Routes a writing method is not sent to, though they are read: the write itself would spoil the world for what follows. */
export const NOT_WRITTEN: Readonly<Record<string, string>> = {
  "/api/config": "rewrites the gateway's settings",
  "/api/onboarding": "rewrites the gateway's settings",
  "/api/instances": "makes a second gateway",
  "/api/terminals": "starts a shell",
};

/**
 * Routes on which nothing sent here by somebody let in gets past the refusal, or finds anything there to answer: each
 * with why. What is searched of such a route is its refusals alone.
 */
export const NOT_REACHED: Readonly<Record<string, string>> = Object.fromEntries([
  ...because("it asks for a secret nobody here holds: a one-time grant or code, a password, or the word an engine or its hook is given", `
    /api/auth/bootstrap /api/auth/login /api/auth/pair /api/internal/held/tools-served /api/internal/hook /mcp`),
  ...because("it answers only a chat that proves which it is, in a turn, a run, a walk or a call of its own", `
    /api/board-walk/turn/: /api/calendar/run-turn/context /api/calendar/run-turn/submit /api/compactions /api/decisions
    /api/decisions/:/withdraw /api/heartbeats /api/heartbeats/: /api/voice/end /api/member/decisions/:/answer /api/memory/scope`),
  ...because("the board member here may not: their role on that board does not allow it, or it is done on their own board only", `
    /api/member/boards/:/employees /api/member/boards/:/employees/: /api/member/boards/:/invites
    /api/member/boards/:/invites/: /api/member/boards/:/members /api/member/boards/:/members/: /api/member/boards/:/privacy
    /api/member/boards/:/projects /api/member/todos/:/assign /api/member/todos/:/deadline-fixes /api/member/todos/:/start`),
  ...because("it names a record the test does not make, so only its refusals are searched", `
    /api/boards/:/invites/: /api/calendar/blocks/: /api/calendar/busy/: /api/calendar/changes/:/undo /api/calendar/events/:/:
    /api/calendar/events/:/:/todo /api/calendar/occurrences/:/skip /api/calendar/series/: /api/connectors/:/qr
    /api/connectors/:/send /api/hooks/:/enabled /api/member/employees/: /api/member/projects/:
    /api/member/projects/:/archive /api/member/projects/:/unarchive /api/member/todos/:/attachments/:
    /api/people/:/employee-chats/:/stop /api/people/:/employee-chats/stop /api/people/:/reset-link /api/people/invites/:
    /api/human-notes/:/changes/:/undo /api/human-notes/:/versions/:/restore /api/human-notes/:/unplaced/: /api/human-notes/preview
    /api/personal-employees/: /api/projects/: /api/projects/:/archive /api/projects/:/unarchive /api/sprints/:
    /api/sprints/:/start /api/work-items/:/attachments/:`),
  ...because("starting a shell would be its one answer, so no write is sent to it", "/api/terminals"),
  ...because("the start of the addresses under it, and nothing of its own", "/api/auto-dispatch /api/memory/ /api/member/memory/"),
  ...because("no address: what the log writes in place of a webhook's secret one", "/hooks/…"),
]);

/** Events a long or a slow run stays up long enough to hear, and a short one does not. */
export const EVENTS_SENT_LATE: readonly string[] = ["config:reloaded", "cron:run-finished"];

/**
 * The live events nothing here sets off, each with why. Every other one the shared contract names has to be heard by
 * somebody, and no frame heard by somebody who may not read the note may hold a planted word or a marked chat.
 */
export const EVENTS_NOT_DRIVEN: Readonly<Record<string, string>> = Object.fromEntries([
  ...["session:archived", "session:stopped", "session:external-turn", "session:terminal-wait", "session:compacted",
    "session:interrupted", "session:background"].map((event) => [event, "a turn that is running, or an engine, sends it: the stand-ins do neither. The filter is asked about it"]),
  ["chat:delta", "a turn of a board member's own chat sends it, to that member alone"],
  ...["hooks:run", "apps:changed", "app:notice", "work-grants:changed", "voice:install"]
    .map((event) => [event, "nothing that sends it is set up here: no hook, app, work host or speech install. It names no chat"]),
  ...EVENTS_SENT_LATE.map((event) => [event, "sent later than a short run waits. It names no chat"]),
]);
