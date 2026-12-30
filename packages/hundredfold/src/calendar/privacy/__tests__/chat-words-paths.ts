/**
 * Every place in the gateway that gives out a chat's words, or starts or feeds a chat, and how it holds to the marks
 * (specs/025-notes-canvas, P8). `note-marks-guard.test.ts` fails on a file or a call that is not here; the access test over
 * every route (T070) reads the same lists. Paths are from `src/`.
 */

/** The calls that read, list, make or feed a chat. */
export const CHAT_CALLS = [
  "getMessages", "getPartialMessages", "getMessagePage", "searchMessages", "searchSessions", "searchSessionsFiltered", "listSessions",
  "listChildSessions", "listPinnedSessions", "listSessionsByIdPrefix", "listChatsOf", "spawnSession", "createSession",
  "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "enqueueQueueItem", "insertMessage",
] as const;

export type ChatCall = (typeof CHAT_CALLS)[number];

export interface ChatPath {
  calls: readonly ChatCall[];
  /** How the marks hold here: where they are asked or handed on, or why there is nothing to ask. */
  marks: string;
}

const path = (marks: string, ...calls: ChatCall[]): ChatPath => ({ marks, calls });

/** A turn of the chat itself, or the gateway's own note in it: nothing of another chat. */
const OWN = "the chat's own turn or row: nothing of another chat";
/** Made or briefed from Todos, events, hooks and settings, which are writes and take no note's mark. */
const NOT_A_CHATS_WORDS = "briefed from Todos, events or settings, never from a chat's words";
/** Words from one chat to another through the outbox: `markDelivery` hands them on in the claim. */
const DELIVERY = "claimed in the outbox, where markDelivery hands a source chat's marks on";
/** Reads for the gateway's own bookkeeping: nothing of them reaches a reader. */
const BOOKKEEPING = "the gateway's own upkeep: no words or titles reach a reader";

export const CHAT_PATHS: Readonly<Record<string, ChatPath>> = {
  "accounts/member-chat-live.ts": path("reached through ownChatOf, which asks the notes", "getPartialMessages", "insertMessage"),
  "accounts/member-chat-routes.ts": path("ownChatOf, and the list leaves out what the member may not read", "getMessagePage", "listChatsOf"),
  "accounts/member-comments.ts": path("refuses a tag: hands nothing back", "listSessionsByIdPrefix"),
  "apps/app-message.ts": path("an app's words: apps reach no human note", "claimSessionDelivery"),
  "apps/host/context-gateway.ts": path("an app's words: apps reach no human note", "spawnSession"),
  "apps/side-sessions.ts": path(BOOKKEEPING, "listSessions"),
  "board-hooks/actions.ts": path(NOT_A_CHATS_WORDS, "spawnSession"),
  "board-walk/walk.ts": path("counts chats; the walk's own reason goes into a Dispatcher's brief, and its tools reach no chat and no note", "listSessions"),
  "calendar/hooks/actions.ts": path(NOT_A_CHATS_WORDS, "spawnSession"),
  "calendar/runs/session.ts": path("a run's brief; an earlier run's words are asked and handed on in earlier-words.ts", "spawnSession"),
  "decisions/service.ts": path("the operator's answer, into the chat that asked", "claimSessionDelivery"),
  "engines/opencode-server-turn.ts": path("the engine's own thread, not a chat of ours", "createSession"),
  "engines/opencode-v2-turn.ts": path("the engine's own thread, not a chat of ours", "createSession"),
  "gateway/api.ts": path("session routes are behind the session gate, sessionReader and hiddenSessionIds; a message, a spawn and a delegation are marked by the recorder, a delegation also as its chat is made; a copy by copyMarks",
    "createSession", "enqueueQueueItem", "getMessagePage", "getMessages", "insertMessage", "listChildSessions", "listSessions", "spawnSession"),
  "gateway/delegation-fresh-session.ts": path(BOOKKEEPING, "listChildSessions"),
  "gateway/delegation-handoff.ts": path("the delegator's brief: the recorder marks the session the delegation answers with, and announceDelegation marks it before the manager is told", "claimSessionDelivery"),
  "gateway/department-scope/session-routes.ts": path("hiddenSessionIds and sessionReader",
    "listChildSessions", "listPinnedSessions", "listSessions", "listSessionsByIdPrefix", "searchMessages", "searchSessions", "searchSessionsFiltered"),
  "gateway/external-turns.ts": path(OWN, "getMessages", "insertMessage"),
  "gateway/files.ts": path("a file put into a chat: handOnNoteMarks as the file is taken, before it is saved or shown", "insertMessage"),
  "gateway/held/chats.ts": path("givenWords on a read or a child, marked chats left out of a list, and a started chat marked as it is made", "getMessages", "listChildSessions", "spawnSession"),
  "gateway/lateral-send-watch.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/manager-visibility.ts": path("finds the manager's chat: gives nothing back", "searchSessionsFiltered"),
  "gateway/member-chats.ts": path("the member's own words, into their own chat", "enqueueQueueItem", "spawnSession"),
  "gateway/remote-mcp/principal.ts": path("makes the connector's empty chat", "createSession"),
  "gateway/search-api.ts": path("hiddenSessionIds", "searchMessages", "searchSessionsFiltered"),
  "gateway/self-compaction-api.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/server.ts": path(BOOKKEEPING, "listSessions"),
  "gateway/session-fallback-cascade.ts": path(BOOKKEEPING, "listChildSessions"),
  "gateway/session-waits-api.ts": path("sessionReader", "listSessions"),
  "gateway/sessions-list-api.ts": path("hiddenSessionIds", "listPinnedSessions", "listSessions", "listSessionsByIdPrefix", "searchSessions"),
  "gateway/spawn-session.ts": path("makes the chat its caller asked for: the caller marks it (the recorder, or onCreated)", "createSession", "enqueueQueueItem", "insertMessage"),
  "gateway/status-reconciler.ts": path(BOOKKEEPING, "listSessions"),
  "gateway/stopped-sends.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/terminal-api.ts": path("makes a terminal, with no words", "createSession"),
  "gateway/todo-dispatch.ts": path("a Dispatcher briefed from the Todo; a member's agent's task is marked as its chat is made (held/todos.ts names the writer, todo-employee-session.ts marks)", "createSession", "enqueueQueueItem", "insertMessage"),
  "gateway/todo-employee-session.ts": path("a comment a chat wrote hands that chat's note marks on, live or new (delivery.from)",
    "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "createSession", "enqueueQueueItem", "insertMessage"),
  "gateway/todo-session-tags.ts": path("resolves a tag to a chat: the delivery is todo-employee-session.ts", "listSessionsByIdPrefix"),
  "gateway/web-turn-surface.ts": path(OWN, "insertMessage"),
  "heartbeats/delivery.ts": path("a chat's own heartbeat", "claimSessionDelivery"),
  "search/entity-results.ts": path("hiddenSessionIds", "searchSessionsFiltered"),
  "search/global-search.ts": path("searchSessions of entity-results.ts, which asks hiddenSessionIds", "searchSessions"),
  "sessions/awaiting-first-message.ts": path(BOOKKEEPING, "getMessages"),
  "sessions/callbacks.ts": path(DELIVERY, "claimSessionDelivery"),
  "sessions/held/check/start.ts": path("the engine check's own chats", "createSession", "getMessages"),
  "sessions/held/failure.ts": path(OWN, "insertMessage"),
  "sessions/incoming-turn.ts": path("a turn's own row: whoever sent it was judged and marked where it was sent", "insertMessage"),
  "sessions/login-stops.ts": path(OWN, "enqueueQueueItem"),
  "sessions/lost-background-tasks.ts": path(DELIVERY, "claimSessionDelivery"),
  "sessions/manager.ts": path("a connector's message into its chat", "createSession", "insertMessage"),
  "sessions/rate-limit-hop-prompt.ts": path(OWN, "getMessages"),
  "sessions/restart-resume.ts": path(DELIVERY, "claimSessionDelivery"),
  "sessions/switch-notice.ts": path(OWN, "insertMessage"),
  "sessions/todo-archive.ts": path(BOOKKEEPING, "listSessions"),
  "sessions/turn/auto-compact.ts": path(BOOKKEEPING, "listChildSessions"),
  "sessions/turn/engine-run.ts": path(OWN, "insertMessage"),
  "sessions/turn/preflight.ts": path(OWN, "getMessages"),
  "sessions/turn/rate-limit-turn.ts": path(OWN, "insertMessage"),
  "sessions/turn/runner.ts": path(OWN, "getMessages", "getPartialMessages"),
  "sessions/turn/settle.ts": path(OWN, "insertMessage"),
  "voice/deliver.ts": path("the speaker's words, into the chat they are on", "enqueueQueueItem"),
  "work-items/child-settle-wake.ts": path("quotes a Todo, not a chat", "claimSessionDelivery"),
  "work-items/open-delegations.ts": path(BOOKKEEPING, "listChildSessions"),
  "work-items/quiet-watch.ts": path("quotes a Todo, not a chat", "claimSessionDelivery"),
};

/** Questions that are answered by private boards alone, or are about chats' boards and want the notes asked beside them. */
export const BOARD_QUESTIONS = /\.active\b|\bboards\.size\b|\b(privateBoards|hiddenBoards|privateBoardsCarried|markedBoards|sessionsCarrying)\(/g;

/** How often each file that works with private boards asks one, and why that is enough there. */
export const BOARD_QUESTION_USES: Readonly<Record<string, { uses: number; why: string }>> = {
  "accounts/member-reads.ts": { uses: 1, why: "a member's boards" },
  "accounts/routes-boards.ts": { uses: 1, why: "a board's own settings" },
  "board-walk/board.ts": { uses: 1, why: "Todos on private boards" },
  "board-walk/walk.ts": { uses: 3, why: "the walk's own field of that name, not this question" },
  "calendar/privacy/board-move.ts": { uses: 1, why: "a Todo moving between boards" },
  "calendar/privacy/calendar-replies.ts": { uses: 4, why: "whether a Todo is private; a run's words, with notesCarried beside; the notice and the previews' boards" },
  "calendar/privacy/detect.ts": { uses: 3, why: "the board answers themselves; notesCarried sits beside them" },
  "calendar/privacy/feed.ts": { uses: 2, why: "the boards of a frame, with the chat's notes beside them" },
  "calendar/privacy/mark-readers.ts": { uses: 1, why: "which boards a scheduled dispatch may write to: a write, which a note does not limit" },
  "calendar/privacy/notice.ts": { uses: 2, why: "the board notice, with the note's beside it" },
  "calendar/privacy/readable.ts": { uses: 11, why: "`active` and `anyMarked` themselves, Todos, boards and lists of Todos" },
  "calendar/privacy/session-access.ts": { uses: 3, why: "the board half of a list, with the notes' half beside it" },
  "calendar/privacy/words.ts": { uses: 1, why: "words held to a board" },
  "calendar/runs/context.ts": { uses: 1, why: "the boards of the Todos a run is shown" },
  "calendar/runs/earlier-words.ts": { uses: 2, why: "whether the Todos a run was shown are readable; its notes are asked in hearRunSession" },
  "calendar/runs/routes.ts": { uses: 1, why: "an earlier run's words, with hiddenNotes beside" },
  "calendar/series-access.ts": { uses: 1, why: "a board's owner" },
  "calendar/series-routes.ts": { uses: 1, why: "repeating Todos by board" },
  "gateway/departments-api.ts": { uses: 6, why: "boards and departments" },
  "gateway/private-mark-recorder.ts": { uses: 3, why: "the board marks, with notesCarried beside" },
  "gateway/private-todo-gate.ts": { uses: 1, why: "one Todo" },
  "gateway/project-brief.ts": { uses: 1, why: "a project's board" },
  "gateway/project-events.ts": { uses: 1, why: "a project's board" },
  "gateway/projects-api.ts": { uses: 2, why: "projects by board" },
};
