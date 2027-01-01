/**
 * Every place in the gateway that gives out a chat's words, or starts or feeds a chat, and how it holds to the marks
 * (specs/025-notes-canvas, P8). `note-marks-guard.test.ts` fails on a file or a call that is not here; the access test over
 * every route (T070) reads the same lists. Paths are from `src/`.
 *
 * What the list can't see: a read of one row by its id (`getSession`, `getQueueItem`, `getSessionDelivery`), which is
 * everywhere, and a second call of a listed kind in a file already listed.
 */

/** The calls that read, list, make or feed a chat. */
export const CHAT_CALLS = [
  "getMessages", "getPartialMessages", "getMessagePage", "searchMessages", "searchSessions", "searchSessionsFiltered", "listSessions",
  "listChildSessions", "listPinnedSessions", "listSessionsByIdPrefix", "listChatsOf", "spawnSession", "createSession",
  "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "enqueueQueueItem", "insertMessage",
  "getMessageContext", "loadRawTranscript", "loadTranscriptMessages", "readSubagentTranscript",
  "listStartedSessions", "listStartedSessionsWith", "listSessionsByWorkItem", "listSessionsCreatedSince", "listSessionsIn",
  "listRecentPerGroup", "listSessionsForGroup", "listScheduledMessagesFor", "getQueueItems",
  "listAllPendingQueueItems", "listPendingSessionDeliveries", "listDeadLetterSessionDeliveries",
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
/** Who is working what, and in what state. */
const STATE = "reads ids and states of the chats on a Todo: no words or titles reach anybody";
const COUNTS = "counts starts: no title leaves";
const GATED = "behind the session gate, which answers a chat the caller may not read as one that is not there";
const PRUNED = "a row naming a chat the caller may not read is left out of the reply (filterPrivateReplies)";
/** Reads for the gateway's own bookkeeping: nothing of them reaches a reader. */
const BOOKKEEPING = "the gateway's own upkeep: no words or titles reach a reader";

export const CHAT_PATHS: Readonly<Record<string, ChatPath>> = {
  "accounts/member-chat-live.ts": path("reached through ownChatOf, which asks the notes", "getPartialMessages", "insertMessage"),
  "accounts/member-chat-routes.ts": path("ownChatOf, and the list leaves out what the member may not read", "getMessagePage", "listChatsOf"),
  "accounts/member-comments.ts": path("refuses a tag: hands nothing back", "listSessionsByIdPrefix"),
  "accounts/member-todo-work.ts": path("each chat is opened as ownChatOf would open it, which asks the notes", "listSessionsByWorkItem"),
  "accounts/member-writes.ts": path(STATE, "listSessionsByWorkItem"),
  "apps/app-message.ts": path("an app's words: apps reach no human note", "claimSessionDelivery"),
  "apps/host/context-gateway.ts": path("an app's words: apps reach no human note", "spawnSession"),
  "apps/side-sessions.ts": path(BOOKKEEPING, "listSessions"),
  "board-hooks/actions.ts": path(NOT_A_CHATS_WORDS, "spawnSession"),
  "board-walk/board.ts": path(STATE, "listSessionsByWorkItem"),
  "board-walk/snapshot-accounts.ts": path(COUNTS, "listSessionsCreatedSince"),
  "board-walk/snapshot.ts": path(COUNTS, "listStartedSessions"),
  "board-walk/started-sessions.ts": path("makes the rows, with their titles, for the two readers above and the route that prunes them", "listSessionsCreatedSince", "listStartedSessionsWith"),
  "board-walk/walk.ts": path("counts chats; the walk's own reason goes into a Dispatcher's brief, and its tools reach no chat and no note", "listSessions"),
  "calendar/hooks/actions.ts": path(NOT_A_CHATS_WORDS, "spawnSession"),
  "calendar/runs/session.ts": path("a run's brief; an earlier run's words are asked and handed on in earlier-words.ts", "spawnSession"),
  "decisions/service.ts": path("the answer, into the chat that asked or to the Todo's owner, which takes the asker's marks (the answer quotes the question)", "claimSessionDelivery"),
  "engines/opencode-server-turn.ts": path("the engine's own thread, not a chat of ours", "createSession"),
  "engines/opencode-v2-turn.ts": path("the engine's own thread, not a chat of ours", "createSession"),
  "gateway/api.ts": path("session routes are behind the session gate, sessionReader and hiddenSessionIds; a message, a title, a spawn and a delegation are marked in the write that stores them (handOver), a delegation's named parent by handOnDelegation; a copy by copyMarks; a transcript or a hit's surroundings are behind the session gate, a Todo's chats are filtered by sessionReader, dead letters are pruned",
    "createSession", "enqueueQueueItem", "getMessagePage", "getMessages", "insertMessage", "listChildSessions", "listSessions", "spawnSession", "getMessageContext", "loadRawTranscript", "loadTranscriptMessages", "listSessionsByWorkItem", "listDeadLetterSessionDeliveries"),
  "gateway/board-walk-api.ts": path(PRUNED, "listStartedSessions", "listStartedSessionsWith"),
  "gateway/callback-queue-recovery.ts": path(BOOKKEEPING, "listAllPendingQueueItems"),
  "gateway/delegation-fresh-session.ts": path(BOOKKEEPING, "listChildSessions"),
  "gateway/delegation-handoff.ts": path("the caller's brief: handOver marks every chat that gets it in the write that stores it, and handOnDelegation gives the delegate its named parent's", "claimSessionDelivery"),
  "gateway/department-scope/session-routes.ts": path("hiddenSessionIds and sessionReader",
    "listChildSessions", "listPinnedSessions", "listSessions", "listSessionsByIdPrefix", "searchMessages", "searchSessions", "searchSessionsFiltered"),
  "gateway/department-scope/todo-reads.ts": path("sessionReader", "listSessionsByWorkItem"),
  "gateway/external-turns.ts": path(OWN, "getMessages", "insertMessage"),
  "gateway/files.ts": path("a file put into a chat: the pusher's note marks before it is saved, and all its marks in the write that posts it (handOver)", "insertMessage"),
  "gateway/held/chats.ts": path("givenWords on a read or a child, marked chats left out of a list, and a started chat marked as it is made", "getMessages", "listChildSessions", "spawnSession"),
  "gateway/held/todos.ts": path("whether an earlier delegation's Todo has a chat working it, and that chat's id and status: none of its words", "listSessionsByWorkItem"),
  "gateway/lateral-send-watch.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/manager-visibility.ts": path("finds the manager's chat: gives nothing back", "searchSessionsFiltered"),
  "gateway/member-chats.ts": path("the member's own words, into their own chat", "enqueueQueueItem", "spawnSession"),
  "gateway/queue-routes.ts": path(GATED, "getQueueItems"),
  "gateway/remote-mcp/principal.ts": path("makes the connector's empty chat", "createSession"),
  "gateway/scheduled-messages-api.ts": path("readsScheduledMessage", "listScheduledMessagesFor"),
  "gateway/search-api.ts": path("hiddenSessionIds", "searchMessages", "searchSessionsFiltered"),
  "gateway/self-compaction-api.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/server.ts": path(BOOKKEEPING, "listSessions"),
  "gateway/session-fallback-cascade.ts": path(BOOKKEEPING, "listChildSessions"),
  "gateway/session-inspector-api.ts": path("readsScheduledMessage", "listScheduledMessagesFor"),
  "gateway/session-waits-api.ts": path("sessionReader", "listSessions"),
  "gateway/sessions-list-api.ts": path("hiddenSessionIds", "listPinnedSessions", "listSessions", "listSessionsByIdPrefix", "searchSessions", "listRecentPerGroup", "listSessionsForGroup"),
  "gateway/spawn-session.ts": path("makes the chat its caller asked for: the caller marks it (the recorder, or onCreated)", "createSession", "enqueueQueueItem", "insertMessage"),
  "gateway/status-reconciler.ts": path(BOOKKEEPING, "listSessions"),
  "gateway/stopped-sends.ts": path(DELIVERY, "claimSessionDelivery"),
  "gateway/subagent-transcript-api.ts": path(GATED, "readSubagentTranscript"),
  "gateway/terminal-api.ts": path("makes a terminal, with no words", "createSession"),
  "gateway/todo-dispatch.ts": path("a Dispatcher briefed from the Todo, marked in the write that makes it with the marks of the chat that started it (storeMarked, wordsOf); a start with no chat behind it carries the Todo's and the gateway's words only", "createSession", "enqueueQueueItem", "insertMessage", "listSessionsByWorkItem"),
  "gateway/todo-employee-session.ts": path("what a chat wrote hands that chat's marks on in the write that stores it, live or new (storeMarked with wordsOf, and delivery.from or marksFrom for note marks)",
    "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "createSession", "enqueueQueueItem", "insertMessage"),
  "gateway/todo-session-tags.ts": path("resolves a tag to a chat: the delivery is todo-employee-session.ts", "listSessionsByIdPrefix"),
  "gateway/web-turn-surface.ts": path(OWN, "insertMessage"),
  "gateway/work-item-authority.ts": path(STATE, "listSessionsByWorkItem"),
  "gateway/work-item-owner.ts": path(STATE, "listSessionsByWorkItem"),
  "gateway/work-item-status-lane.ts": path(STATE, "listSessionsByWorkItem"),
  "heartbeats/child-watch.ts": path(STATE, "listSessionsByWorkItem"),
  "heartbeats/delivery.ts": path("a chat's own heartbeat", "claimSessionDelivery"),
  "search/entity-results.ts": path("hiddenSessionIds", "searchSessionsFiltered"),
  "search/global-search.ts": path("searchSessions of entity-results.ts, which asks hiddenSessionIds", "searchSessions"),
  "sessions/awaiting-first-message.ts": path(BOOKKEEPING, "getMessages"),
  "sessions/callbacks.ts": path(DELIVERY, "claimSessionDelivery", "listPendingSessionDeliveries"),
  "sessions/detachments.ts": path(STATE, "listSessionsByWorkItem"),
  "sessions/held/check/start.ts": path("the engine check's own chats", "createSession", "getMessages"),
  "sessions/held/failure.ts": path(OWN, "insertMessage"),
  "sessions/incoming-turn.ts": path("a turn's own row: whoever sent it was judged and marked where it was sent", "insertMessage"),
  "sessions/login-stops.ts": path(OWN, "enqueueQueueItem"),
  "sessions/lost-background-tasks.ts": path(DELIVERY, "claimSessionDelivery"),
  "sessions/manager.ts": path("a connector's message into its chat", "createSession", "insertMessage"),
  "sessions/rate-limit-hop-prompt.ts": path(OWN, "getMessages"),
  "sessions/restart-resume.ts": path(DELIVERY, "claimSessionDelivery"),
  "sessions/session-tree-rows.ts": path("each row is kept only where the reader may read it (mayRead)", "listSessionsIn"),
  "sessions/switch-notice.ts": path(OWN, "insertMessage"),
  "sessions/todo-archive.ts": path(BOOKKEEPING, "listSessions"),
  "sessions/turn/auto-compact.ts": path(BOOKKEEPING, "listChildSessions"),
  "sessions/turn/engine-run.ts": path(OWN, "insertMessage"),
  "sessions/turn/preflight.ts": path(OWN, "getMessages"),
  "sessions/turn/rate-limit-turn.ts": path(OWN, "getMessages", "insertMessage"),
  "sessions/turn/runner.ts": path(OWN, "getMessages", "getPartialMessages"),
  "sessions/turn/settle.ts": path(OWN, "insertMessage"),
  "voice/deliver.ts": path("the speaker's words, into the chat they are on", "enqueueQueueItem"),
  "work-items/attempt-evidence.ts": path(STATE, "listSessionsByWorkItem"),
  "work-items/child-settle-wake.ts": path("quotes a Todo, not a chat", "claimSessionDelivery", "listSessionsByWorkItem"),
  "work-items/employee-sessions.ts": path(STATE, "listSessionsByWorkItem"),
  "work-items/open-delegations.ts": path(BOOKKEEPING, "listChildSessions"),
  "work-items/quiet-watch.ts": path("quotes a Todo, not a chat", "claimSessionDelivery", "listSessionsByWorkItem"),
  "work-items/recovery-controller.ts": path(STATE, "listSessionsByWorkItem"),
  "work-items/restart-block-note.ts": path("a Todo comment with the gateway's own interruption text: none of a chat's words", "listSessionsByWorkItem"),
  "work-items/todo-detachments.ts": path(STATE, "listSessionsByWorkItem"),
  "work-items/todo-owner-session.ts": path(STATE, "listSessionsByWorkItem"),
  "work-items/transitions.ts": path(STATE, "listSessionsByWorkItem"),
};

/** Questions that are answered by private boards alone, or are about chats' boards and want the notes asked beside them. */
export const BOARD_QUESTIONS = /\.active\b|\bboards\.size\b|\b(privateBoards|hiddenBoards|privateBoardsCarried|markedBoards|sessionsCarrying)\(/g;

/** How often each file that works with private boards asks one, and why that is enough there. */
export const BOARD_QUESTION_USES: Readonly<Record<string, { uses: number; why: string }>> = {
  "accounts/member-chat-access.ts": { uses: 2, why: "the chats closed by a board, with those closed by a note beside" },
  "accounts/member-reads.ts": { uses: 1, why: "a member's boards" },
  "accounts/member-sockets.ts": { uses: 1, why: "a member told to read again when a board changes; no event says a note was shared or unshared" },
  "board-walk/board.ts": { uses: 1, why: "Todos on private boards" },
  "board-walk/walk.ts": { uses: 3, why: "the walk's own field of that name, not this question" },
  "calendar/orders/readers.ts": { uses: 2, why: "the Todos an order names, and the boards they are on; a note marks neither" },
  "calendar/privacy/board-move.ts": { uses: 2, why: "a Todo or a project moving between boards" },
  "calendar/privacy/calendar-replies.ts": { uses: 3, why: "whether a Todo is private, and the previews' boards" },
  "calendar/privacy/detect.ts": { uses: 3, why: "the board answers themselves; notesCarried sits beside them" },
  "calendar/privacy/feed.ts": { uses: 3, why: "the boards of a frame, with the chat's notes beside them; the boards a change is told for" },
  "calendar/privacy/file-access.ts": { uses: 1, why: "what the chats a file is in carry, which is what a file in them carries" },
  "calendar/privacy/mark-readers.ts": { uses: 1, why: "which boards a scheduled dispatch may write to: a write, which a note does not limit" },
  "calendar/privacy/notice.ts": { uses: 4, why: "the board notice, with the note's beside it; which boards a viewer is told of; a start that names Todos" },
  "calendar/privacy/readable.ts": { uses: 11, why: "`active` and `anyMarked` themselves, Todos, boards and lists of Todos" },
  "calendar/privacy/run-words.ts": { uses: 3, why: "the Todos a run was shown; its session's notes are asked beside its boards" },
  "calendar/privacy/session-access.ts": { uses: 3, why: "the board half of a list, with the notes' half beside it" },
  "calendar/privacy/words.ts": { uses: 1, why: "words held to a board" },
  "calendar/runs/context.ts": { uses: 1, why: "the boards of the Todos a run is shown" },
  "calendar/runs/earlier-words.ts": { uses: 1, why: "the boards of an earlier run and its Todos, with its notes recorded beside" },
  "calendar/runs/routes.ts": { uses: 1, why: "an earlier run's words, with hiddenNotes beside" },
  "calendar/series-access.ts": { uses: 1, why: "a board's owner" },
  "calendar/series-routes.ts": { uses: 1, why: "repeating Todos by board" },
  "gateway/departments-api.ts": { uses: 5, why: "boards and departments" },
  "gateway/private-mark-recorder.ts": { uses: 3, why: "the board marks, with notesCarried beside" },
  "gateway/private-todo-gate.ts": { uses: 1, why: "one Todo" },
  "gateway/project-brief.ts": { uses: 1, why: "a project's board" },
  "gateway/project-events.ts": { uses: 1, why: "a project's board" },
  "gateway/projects-api.ts": { uses: 2, why: "projects by board" },
  "memory/access.ts": { uses: 1, why: "whether a memory store is a private board's; a chat's note marks are asked in memory/routes.ts" },
  "sessions/context/private-departments.ts": { uses: 1, why: "a department's name in a prompt" },
};

/**
 * Who is behind a chat (T012, plan.md P7, `session_note_people`): written before the words reach the chat, or with them.
 * The types hold the writers of `session_people` to it: a call that names its people there without naming them for notes
 * does not compile. The lists below are for what the types let through: a call that names nobody at all, a message, a card
 * or a queued turn written by a new hand, and a row written past the two modules.
 */

/** The calls that start a chat, put somebody else's words into one, or copy one. Each names `noteBehind`, or is listed. */
export const BEHIND_CALLS = [
  "createSession", "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "spawnSession", "startTodoDispatcher",
  "startPuttingInProgress", "wakeEmployeeOnTodo", "wakeRootOnTodo", "deliverIntoSession", "deliverIntoSessionOutcome",
  "runCronJob", "route",
];

const CHAT_SOURCE = "the source is a chat, whose people go with the delivery (noteBehindOfDelivery)";
const HANDED = "hands on the input it was given, which names them";

/** Calls that do not say `noteBehind`, as `file function`, and why that is right. */
export const BEHIND_UNNAMED: Record<string, [count: number, why: string]> = {
  "apps/host/context-gateway.ts spawnSession": [1, "hands an app's input on; both of the host's callers name nobody it can (unrecorded)"],
  "calendar/runs/session.ts spawnSession": [1, "spawnInput, in the same file, names the owner"],
  "engines/opencode-server-turn.ts createSession": [2, "the engine's own thread, not a chat of ours"],
  "engines/opencode-v2-turn.ts createSession": [2, "the engine's own thread, not a chat of ours"],
  "gateway/connector-route.ts route": [1, "its options, above, name the operator"],
  "gateway/remote-mcp/principal.ts createSession": [1, "an empty chat: the list is started on the next line"],
  "gateway/spawn-session.ts createSession": [1, "spawnPeople, above it, names both lists"],
  "gateway/member-start.ts startTodoDispatcher": [1, HANDED],
  "gateway/todo-comment-routing.ts deliverIntoSessionOutcome": [1, "the input made in wakeTarget names them"],
  "gateway/todo-comment-routing.ts wakeEmployeeOnTodo": [1, "the input made in wakeTarget names them"],
  "gateway/todo-comment-routing.ts wakeRootOnTodo": [1, "the input made in wakeTarget names them"],
  "gateway/todo-dispatch.ts wakeEmployeeOnTodo": [1, "personalWake carries the start's own"],
  "gateway/todo-employee-session.ts claimSessionDelivery": [1, "the identity above it names them"],
  "gateway/todo-employee-session.ts claimSessionDeliveryWithinSourceLimit": [1, "the identity above it names them"],
  "gateway/todo-employee-session.ts deliverIntoSessionOutcome": [2, HANDED],
  "decisions/service.ts wakeEmployeeOnTodo": [1, "the input above it names them"],
  "decisions/service.ts wakeRootOnTodo": [1, "the input above it names them"],
  "sessions/callbacks.ts claimSessionDelivery": [4, CHAT_SOURCE],
  "sessions/lost-background-tasks.ts claimSessionDelivery": [1, CHAT_SOURCE],
  "sessions/registry.ts claimSessionDelivery": [1, HANDED],
  "sessions/restart-resume.ts claimSessionDelivery": [2, CHAT_SOURCE],
  "gateway/self-compaction-api.ts claimSessionDelivery": [2, CHAT_SOURCE],
  "gateway/stopped-sends.ts claimSessionDelivery": [1, CHAT_SOURCE],
  "gateway/lateral-send-watch.ts claimSessionDelivery": [1, CHAT_SOURCE],
};

/** Every file that writes a message or a queued turn into a chat, how often, and where its people are recorded. */
export const BEHIND_WORDS: Record<string, [calls: number, why: string]> = {
  "accounts/member-chat-live.ts": [1, "the chat's own half-written reply, kept when it is cut off"],
  "decisions/cards.ts": [1, "the card in the asker's chat: its own question, and the answerer is written first (decisions/service.ts)"],
  "gateway/api.ts": [7, "a delegation's brief (named as the chat is made), a sent message and the notice sent with it (written with the message), an old transcript copied in for display, and the cards of a chat's own acts"],
  "gateway/delegation-handoff.ts": [1, "the card in the parent's chat: whose words the task is are written first, where the parent is not the caller"],
  "gateway/external-turns.ts": [2, "the engine's own turns in its own terminal"],
  "gateway/files.ts": [1, "a file pushed into a chat: session-file-read.ts records the pusher first"],
  "gateway/member-chats.ts": [1, "a member's message into a chat of their own agent: they are behind every chat of it"],
  "gateway/spawn-session.ts": [2, "the first message of a chat made with its people"],
  "gateway/todo-dispatch.ts": [2, "a Dispatcher's brief, into a chat made with its people"],
  "gateway/todo-employee-session.ts": [2, "a first turn, into a chat made with its people"],
  "gateway/web-turn-surface.ts": [1, "the gateway's own notice in the chat"],
  "sessions/held/failure.ts": [1, "the gateway's own notice in the chat"],
  "sessions/incoming-turn.ts": [1, "a turn's own row: whoever sent it was recorded where it was sent"],
  "sessions/login-stops.ts": [1, "the chat's own stopped turn, queued again"],
  "sessions/manager.ts": [1, "a connector's message: recorded as the chat is made or written"],
  "sessions/partial-stream.ts": [1, "a card of the chat's own running turn"],
  "sessions/switch-notice.ts": [1, "the gateway's own notice in the chat"],
  "sessions/turn/engine-run.ts": [1, "the chat's own reply"],
  "sessions/turn/rate-limit-turn.ts": [1, "the chat's own reply"],
  "sessions/turn/settle.ts": [1, "the chat's own reply"],
  "voice/deliver.ts": [1, "the speaker's words: recordWriters, above it"],
};

/** The writers of the two lists take the people as an argument they must be given. Where each is called from. */
export const BEHIND_WRITERS: Record<string, number> = {
  "calendar/privacy/people-writes.ts": 3,
  "calendar/privacy/session-people.ts": 4,
  "decisions/service.ts": 1,
  "gateway/api.ts": 2,
  "gateway/delegation-handoff.ts": 1,
  "gateway/pty-ws.ts": 1,
  "gateway/queue-routes.ts": 1,
  "gateway/remote-mcp/principal.ts": 1,
  "gateway/scheduled-messages-api.ts": 2,
  "gateway/session-file-read.ts": 1,
  "sessions/manager.ts": 1,
  "sessions/registry.ts": 3,
  "voice/deliver.ts": 1,
};
