import type { World } from "./access-planted.js";

/**
 * Ways the gateway passes a note's mark from one chat to another (specs/025-notes-canvas, P8, T070), driven as the gateway
 * does it. The chat it lands in is then given words of its own and asked about like any chat that holds the note's words:
 * if the mark was not handed on, somebody who may not read the note is given them. Every call that hands a mark on is
 * listed below, found by the compiler (access-calls.ts), so that a new one fails until it is listed with what drives it.
 */

/** The call is the thing itself: take it out and nothing is stored or answered, so nothing goes on without its mark. */
const ITSELF = "the call does the thing";
/** What comes next asks for what the call returns, so without it the gateway does not compile. */
const TYPED = "a type error";

/**
 * Every call that hands a mark on, as `handOnSites` finds them: how many, and what shows one missing. A is
 * private-note-access, R note-marks-routes, M note-marks-member, C note-marks-calendar, L note-marks-live, F
 * note-marks-files, N note-marks-named, G the agent tools' own test
 * (agent.test), S started-chat-note-marks, and B the
 * private-board tests, for a call a note's mark also goes another way round, or cannot reach.
 */
export const HAND_ON_CALLS: Record<string, [calls: number, shownBy: string]> = {
  "accounts/member-decisions.ts answerMemberDecision → answerDecision": [1, ITSELF],
  "calendar/block-routes.ts blockView → runHearer": [1, "C: a write of the block"],
  "calendar/block-routes.ts createBlock → written": [1, ITSELF],
  "calendar/block-routes.ts patchBlock → written": [1, ITSELF],
  "calendar/block-routes.ts written → blockView": [1, "C: a write of the block"],
  "calendar/change-routes.ts listChanges → recentChanges": [1, ITSELF],
  "calendar/hooks/payload.ts narrowedWords → runHearer": [1, "C: told to no hook"],
  "calendar/hooks/payload.ts tellHook → narrowedWords": [1, "C: told to no hook"],
  "calendar/privacy/calendar-replies.ts calendarReply → runHearer": [1, "C: a read of the calendar and of the runs"],
  "calendar/privacy/file-access.ts markGiven → inheritMarks": [1, "F: a file given on with a message"],
  "calendar/privacy/file-access.ts markGiven → recordNoteMarks": [1, "F: the chat that gives a file on"],
  "calendar/privacy/marks.ts copyMarks → recordNoteMarks": [1, "R: mark a copy"],
  "calendar/privacy/marks.ts inheritMarks → inheritNoteMarks": [1, "R: who the gateway delivers its words to"],
  "calendar/privacy/marks.ts inheritNoteMarks → recordNoteMarks": [1, "R: who a message, a spawn and a delegation go to"],
  "calendar/privacy/marks.ts markDelivery → inheritMarks": [1, "R: who the gateway delivers its words to"],
  "calendar/privacy/run-words.ts hearRunSession → recordNoteMarks": [1, "R: go to the note's reader, and mark a chat"],
  "calendar/privacy/run-words.ts runHearer → hearRunSession": [1, "C: a read of the calendar and of the runs"],
  "calendar/recent-changes.ts recentChanges → runHearer": [1, "R: go to nobody who may not read the note"],
  "calendar/routes.ts readCalendar → calendarReply": [1, "A: no read"],
  "calendar/runs/context.ts runContext → earlierReasons": [1, "A: no read"],
  "calendar/runs/earlier-words.ts earlierReasons → recordNoteMarks": [1, "R: reach a later run"],
  "calendar/runs/routes.ts context → context": [1, ITSELF],
  "calendar/runs/routes.ts readOneRun → runHearer": [1, "A: no read"],
  "calendar/runs/routes.ts readOneRun → runView": [1, "A: no read"],
  "calendar/runs/routes.ts readRuns → runHearer": [1, "C: a read of the calendar and of the runs"],
  "calendar/runs/routes.ts readRuns → runView": [1, "C: a read of the calendar and of the runs"],
  "calendar/runs/routes.ts runView → hearRunSession": [1, "R: go to nobody who may not read the note"],
  "calendar/runs/routes.ts submit → submit": [1, ITSELF],
  "calendar/runs/service.ts context → runContext": [1, ITSELF],
  "calendar/runs/service.ts submit → earlierReasons": [1, "C: what a later run is answered"],
  "decisions/service.ts answerDecision → recordAnswer": [1, ITSELF],
  "decisions/service.ts claimAnswer → inheritNoteMarks": [1, "R: who is told the answer to its question"],
  "decisions/service.ts markAnswerGiven → inheritMarks": [1, "N: the chat whose question it answers"],
  "decisions/service.ts recordAnswer → markAnswerGiven": [1, ITSELF],
  "decisions/service.ts recordAnswer → claimAnswer": [1, ITSELF],
  "gateway/api.ts handleApiRequest → copyMarks": [1, "R: mark a copy"],
  "gateway/api.ts handleApiRequest → createForAgent": [1, ITSELF],
  "gateway/api.ts handleApiRequest → handleFilesRequest": [1, ITSELF],
  "gateway/api.ts handleApiRequest → handOnDelegation": [2, TYPED],
  "gateway/api.ts handleApiRequest → handOver": [4, "R: who a message, a spawn and a delegation go to; none of the words when the mark can't be written"],
  "gateway/api.ts handleApiRequest → announceDelegation": [2, ITSELF],
  "gateway/api.ts handleApiRequest keeps write": [1, ITSELF],
  "gateway/api.ts handleApiRequest → write": [2, ITSELF],
  "gateway/api.ts write → handOver": [1, "N: a title"],
  "gateway/api.ts handleApiRequest → listForAgent": [1, ITSELF],
  "gateway/api.ts handleApiRequest → markGiven": [4, "B: a file from a closed chat; the chat takes a note's mark by the calls beside each"],
  "gateway/api.ts handleApiRequest → readForAgent": [1, ITSELF],
  "gateway/api.ts handleApiRequest → recordReceived": [1, "R: it takes the mark"],
  "gateway/api.ts handleApiRequest → startTodoDispatcher": [1, "S: a dispatch by a chat that read a note"],
  "gateway/api.ts handleApiRequest → searchForAgent": [1, ITSELF],
  "gateway/api.ts handleApiRequest → updateForAgent": [1, ITSELF],
  "gateway/decision-api.ts answer → answerDecision": [1, ITSELF],
  "gateway/delegation-handoff.ts handOnDelegation → inheritNoteMarks": [1, "A: a delegation under a chat that has read the note"],
  "gateway/delegation-handoff.ts announceDelegation → putHandoffCard": [1, ITSELF],
  "gateway/delegation-handoff.ts putHandoffCard → handOver": [1, "R: another chat named as parent, and no card when the mark can't be written"],
  "gateway/department-scope/gate.ts (module) keeps handleKnowledgeRoute": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts handleKnowledgeRoute → knowledgeSearch": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts handleKnowledgeRoute → notesCreate": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts handleKnowledgeRoute → notesList": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts handleKnowledgeRoute → notesRead": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts handleKnowledgeRoute → notesUpdate": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts knowledgeSearch → searchForAgent": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts notesCreate → createForAgent": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts notesList → listForAgent": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts notesRead → readForAgent": [1, ITSELF],
  "gateway/department-scope/knowledge-routes.ts notesUpdate → updateForAgent": [1, ITSELF],
  "gateway/files.ts handleAttachmentJson → finalizeAttachment": [1, ITSELF],
  "gateway/files.ts handleAttachmentMultipart → finalizeAttachment": [1, ITSELF],
  "gateway/files.ts handleSessionAttachment → handleAttachmentJson": [1, ITSELF],
  "gateway/files.ts handleSessionAttachment → handleAttachmentMultipart": [1, ITSELF],
  "gateway/files.ts finalizeAttachment → saveFile": [1, ITSELF],
  "gateway/files.ts finalizeAttachment → inheritNoteMarks": [1, "N: marked before the file is stored"],
  "gateway/files.ts finalizeAttachment → postAttachment": [1, ITSELF],
  "gateway/files.ts postAttachment → handOver": [1, ITSELF],
  "gateway/files.ts saveFile → markStoredFile": [1, "F: what a chat that read a note stores"],
  "gateway/hand-over.ts handOver → inheritMarks": [1, "R: who a message, a spawn and a delegation go to"],
  "gateway/hand-over.ts storeMarked → handOver": [1, ITSELF],
  "gateway/queue-routes.ts (module) keeps editItem": [1, ITSELF],
  "gateway/queue-routes.ts editItem → handOver": [1, "N: a queued message rewritten"],
  "gateway/stored-file-marks.ts markStoredFile → handOver": [1, "F: a file stored into another chat"],
  "gateway/files.ts handleFilesRequest → handleJsonUpload": [1, ITSELF],
  "gateway/files.ts handleFilesRequest → handleMultipartUpload": [1, ITSELF],
  "gateway/files.ts handleJsonUpload → saveFile": [1, ITSELF],
  "gateway/files.ts handleMultipartUpload → saveFile": [1, ITSELF],
  "gateway/held-router.ts answer → recordHeld": [1, "B: what a held chat is handed"],
  "gateway/held-router.ts recordHeld → recordReceived": [1, "B: what a held chat is handed"],
  "gateway/held-router.ts (module) keeps createNote": [1, ITSELF],
  "gateway/held-router.ts (module) keeps listNotes": [1, ITSELF],
  "gateway/held-router.ts (module) keeps readNote": [1, ITSELF],
  "gateway/held-router.ts (module) keeps updateNote": [1, ITSELF],
  "gateway/held/notes.ts createNote → createForAgent": [1, ITSELF],
  "gateway/held/notes.ts listNotes → listForAgent": [1, ITSELF],
  "gateway/held/notes.ts readNote → readForAgent": [1, ITSELF],
  "gateway/held/notes.ts updateNote → updateForAgent": [1, ITSELF],
  "gateway/held/chats.ts givenWords → recordNoteMarks": [1, "M: takes the mark of a chat it reads"],
  "gateway/held/chats.ts listChats → givenWords": [1, "M: takes the mark of a chat it reads"],
  "gateway/held/chats.ts readChat → givenWords": [1, "M: takes the mark of a chat it reads"],
  "gateway/held/chats.ts startChat → handOver": [1, "M: hands its marks to the chat it starts"],
  "gateway/private-mark-recorder.ts record → inheritMarks": [1, "B: what a marked session sends on"],
  "gateway/private-mark-recorder.ts record → recordNamed": [1, "R: a marked chat out of an agent's"],
  "gateway/private-mark-recorder.ts recordNamed → recordNoteMarks": [1, "R: it takes the mark"],
  "gateway/private-mark-recorder.ts recordOnHead → recordNamed": [1, "B: a file as its reply starts"],
  "gateway/private-mark-recorder.ts recordReceived → record": [1, "R: a marked chat out of an agent's"],
  "gateway/private-mark-recorder.ts recordReceived → recordOnHead": [1, "B: a file as its reply starts"],
  "gateway/scheduled-messages-api.ts createRoute → handOver": [1, "R: a message for later"],
  "gateway/scheduled-messages-api.ts createRoute → markGiven": [1, "B: a file sent later; the chat takes a note's mark by the call beside it"],
  "gateway/scheduled-messages-api.ts editRoute → handOver": [1, "L: a rewritten message for later"],
  "gateway/scheduled-messages-api.ts handleRowRoutes → editRoute": [1, ITSELF],
  "gateway/scheduled-messages-api.ts handleSessionRoutes → createRoute": [1, ITSELF],
  "gateway/session-file-read.ts handleSessionFileRoutes → handleSessionAttachment": [1, ITSELF],
  "gateway/todo-dispatch.ts createDispatcherSession → storeMarked": [1, "S: a dispatch by a chat that read a note"],
  "gateway/todo-dispatch.ts startTodoDispatcher → createDispatcherSession": [1, ITSELF],
  "gateway/member-start.ts startPuttingInProgress → startTodoDispatcher": [1, ITSELF],
  "gateway/member-start.ts memberStart → startPuttingInProgress": [1, "no chat's words: a person's own press"],
  "gateway/held/todos.ts startTodo → startPuttingInProgress": [1, "M: a Todo a held chat starts"],
  "gateway/held/todos.ts delegateTodo → startPuttingInProgress": [1, "M: a Todo a held chat delegates"],
  "gateway/dispatch-schedule-fire.ts fireDispatchSchedules keeps startTodoDispatcher": [1, "S: armed for later by a chat that read a note"],
  "gateway/todo-redispatch.ts redispatchTodo → startTodoDispatcher": [1, "no chat's words: the Todo's and the reason its caller gives, judged below"],
  "gateway/todo-recovery.ts tick → redispatchTodo": [1, "no chat's words: one fixed sentence of the gateway's"],
  "gateway/todo-sweeps.ts startTodoSweeps → redispatchTodo": [1, "no chat's words: one fixed sentence of the gateway's"],
  "gateway/todo-quiet-watch.ts startTodoQuietWatch → redispatchTodo": [1, "no chat's words: the gateway's sentences, a Todo's id, title and assignee, and a session id"],
  "gateway/todo-tree-wake.ts startTodoTreeWake → redispatchTodo": [1, "no chat's words: the gateway's sentences and what is written on the child Todos"],
  "board-walk/walk.ts defaultDispatch → startTodoDispatcher": [1, "no note's words: the walk's chat has the board's tools alone, so it reads no note"],
  "gateway/todo-employee-session.ts claimMarked → inheritNoteMarks": [1, "R: a chat it tags in a comment"],
  "gateway/todo-employee-session.ts createLinkedSession → inheritNoteMarks": [1, "R: who a comment of its wakes"],
  "gateway/todo-employee-session.ts deliverIntoSessionOutcome → claimMarked": [1, ITSELF],
  "gateway/todo-employee-session.ts createLinkedSession → storeMarked": [1, "M: the chat a Todo of its words is started in"],
  "gateway/todo-employee-session.ts deliverIntoSessionOutcome → storeMarked": [1, "M: the delegate's chat already on the Todo"],
  "notes/human/agent.ts createForAgent → give": [1, ITSELF],
  "notes/human/agent.ts give → recordNoteMarks": [1, "G: reading, saving and making mark the chat"],
  "notes/human/agent.ts listForAgent → marked": [1, "G: a list marks the chat with what it returned"],
  "notes/human/agent.ts marked → recordNoteMarks": [1, "G: a list and a search mark the chat"],
  "notes/human/agent.ts readForAgent → give": [1, ITSELF],
  "notes/human/agent.ts saved → give": [1, ITSELF],
  "notes/human/agent.ts searchForAgent → marked": [1, "G: a search marks the chat with what it returned"],
  "notes/human/agent.ts updateForAgent → readForAgent": [1, ITSELF],
  "notes/human/agent.ts updateForAgent → saved": [2, ITSELF],
  "sessions/registry.ts claimSessionDelivery → markDelivery": [1, "R: who the gateway delivers its words to"],
  "voice/decision-port.ts answer → answerDecision": [1, ITSELF],
};

/** The chats a mark is handed on to, by how it got there. */
export const HANDED = [
  "readByChat", "filed", "underParent", "parentNamed", "calledBack", "tagged", "commented", "answered", "calendarTold", "runTold", "heldGiven",
  "heldStarted",
] as const;
export type Handed = (typeof HANDED)[number];

export interface HandOns {
  ask: World["ask"];
  done(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<any>;
  agent: World["agent"];
  db: World["db"];
  owner: Record<string, string>;
  /** A board member the note is shared with. */
  member: { id: string; cookie: string };
  note: string;
  /** A chat that has read the note. */
  read: string;
  /** A chat that is new and unmarked. */
  startChat(headers: Record<string, string>, employee: string, prompt: string): Promise<string>;
  idle(): Promise<void>;
  /** A chat of the given kind that has read the note. */
  markedChat(): Promise<string>;
}

export async function handOn(world: HandOns): Promise<Record<Handed, string>> {
  const { done, agent, db, owner, note, read, startChat, idle } = world;
  const registry = await import("../../../sessions/registry.js");
  const neutral = "neutral words";
  const task = async (assignee: string): Promise<string> => {
    const id = (await done("POST", "/api/work-items", owner, { title: "Neutral handed task", department: "ops" })).workItem.id as string;
    await done("POST", `/api/work-items/${id}/assign`, owner, { assignee });
    return id;
  };
  const sessionsOn = (todo: string): string[] => db.prepare("SELECT id FROM sessions WHERE work_item_id = ? ORDER BY created_at, id").pluck().all(todo) as string[];
  /** A chat of bob's working the Todo, which nothing has marked. */
  const working = async (todo: string): Promise<string> => {
    const id = (await done("POST", "/api/delegations", owner, { task: neutral, employee: "bob", workItemId: todo })).sessionId as string;
    await idle();
    return id;
  };
  const comment = async (todo: string, headers: Record<string, string>): Promise<void> => {
    await done("POST", `/api/work-items/${todo}/comments`, headers, { body: "@bob neutral words" });
    await idle();
  };

  // A chat reading a chat that has read the note.
  const readByChat = await startChat(owner, "alice", neutral);
  await done("GET", `/api/sessions/${read}`, agent(readByChat));

  // A chat that has read the note attaching a file to another.
  const filed = await startChat(owner, "alice", neutral);
  await idle();
  const filer = await world.markedChat();
  await done("POST", `/api/sessions/${filed}/attachments`, agent(filer), {
    content: Buffer.from(neutral).toString("base64"), filename: "neutral.txt", caption: neutral,
  });

  // A person starting work under a chat that has read the note.
  const underParent = (await done("POST", "/api/delegations", owner, { task: neutral, employee: "bob", parentSessionId: read })).sessionId as string;
  await idle();

  // A chat that has read the note delegating under a chat of somebody's choosing, which is shown a card of the task.
  const parentNamed = await startChat(owner, "alice", neutral);
  await done("POST", "/api/delegations", agent(read), { task: neutral, employee: "bob", parentSessionId: parentNamed });
  await idle();

  // A child that read the note after it was started, reporting to its parent.
  const calledBack = await startChat(owner, "alice", neutral);
  const child = (await done("POST", "/api/sessions", agent(calledBack), { prompt: neutral, employee: "bob", parentSessionId: calledBack })).id as string;
  await idle();
  const { markNote } = await import("../../../calendar/__tests__/note-marks-fixture.js");
  markNote(db, child, note);
  // A stand-in that answers nothing reports nothing: one that is not there fails, and a failure is reported.
  db.prepare("UPDATE sessions SET engine = 'grok', model = 'none' WHERE id = ?").run(child);
  await done("POST", `/api/sessions/${child}/message`, owner, { message: neutral });
  await idle();

  // A mention in a comment that such a chat writes: into a new chat, and into one already working the Todo.
  const taggedTodo = await task("bob");
  await comment(taggedTodo, agent(read));
  const tagged = sessionsOn(taggedTodo).at(-1)!;
  const commentedTodo = await task("bob");
  const commented = await working(commentedTodo);
  await comment(commentedTodo, agent(read));

  // A question such a chat asked on its Todo, answered after it was gone: the answer goes to whoever else is working it.
  const answeredTodo = await task("bob");
  const asker = await working(answeredTodo);
  markNote(db, asker, note);
  db.prepare("UPDATE work_items SET status = 'executing' WHERE id = ?").run(answeredTodo);
  const question = (await done("POST", "/api/decisions", agent(asker), {
    question: "neutral words?", options: [{ label: "yes" }, { label: "no" }], workItemId: answeredTodo,
  })).decision.id as string;
  await done("POST", `/api/sessions/${asker}/archive`, owner, {});
  const answered = await working(answeredTodo);
  await done("POST", `/api/decisions/${question}/answer`, owner, { option: 1, surface: "needs-you" });
  await idle();

  // A run that such a chat made, which wrote the reason on a block of the calendar.
  const run = (id: string, sessionId: string, status: string): void => {
    db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, '@operator', 'manual', ?, 'f', ?, ?)")
      .run(id, status, new Date().toISOString(), sessionId);
  };
  const earlier = await world.markedChat();
  run("run_2", earlier, "applied");
  // What it was shown, as the scheduler records it: the words of a run that was shown nobody knows what go to no later one.
  (await import("../../../calendar/runs/store.js")).recordRunTodos(db, "run_2", [answeredTodo]);
  const tomorrow = (hours: number): string => new Date(Date.now() + (24 + hours) * 3_600_000).toISOString();
  db.prepare(`INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, run_id, reason, created_at, updated_at)
    VALUES ('block_1', ?, '@operator', ?, ?, 'run', 'run_2', 'neutral words', ?, ?)`)
    .run(answeredTodo, tomorrow(0), tomorrow(1), new Date().toISOString(), new Date().toISOString());
  // Read by a chat, which is given the run's words.
  const calendarTold = await startChat(owner, "alice", neutral);
  await done("GET", `/api/calendar?from=${tomorrow(-24)}&to=${tomorrow(48)}`, agent(calendarTold));
  // Given to a later run. The scheduler is not set up here, so what it asks for the run is asked directly.
  const runTold = registry.createSession({
    engine: "codex", source: "calendar", sourceRef: "calendar:later-run", sessionKey: "calendar:later-run", employee: "alice", title: "a later run",
    people: ["nobody"], noteBehind: (await import("../../../calendar/privacy/session-people.js")).NOTE_NOBODY,
  } as never).id;
  run("run_3", runTold, "running");
  const { runContext } = await import("../../../calendar/runs/context.js");
  const { loadConfig } = await import("../../../shared/config.js");
  runContext({ db, owner: "@operator", runId: "run_3", sessionId: runTold, config: () => loadConfig(), now: Date.now() } as never);

  // A board member's own agent, given the words of another of their chats, and starting one itself.
  const { id: memberId, cookie } = world.member;
  await done("PUT", `/api/people/${memberId}/employee-allowance`, owner, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] });
  const helper = (await done("POST", "/api/member/employees", { cookie }, { displayName: "Helper", persona: "Helps.", engine: "claude", model: "sonnet" })).employee.name as string;
  const { buildHeldChatTools } = await import("../../../mcp/held-chat-tools.js");
  // The stand-in cannot pass the check that a version keeps a held chat to its tools, so it is recorded as having passed.
  (await import("../../../sessions/held/version-gate.js")).writeGate("claude", "2.1.0", "passed");
  const person = `user:${memberId}`;
  const heldChat = (name: string): string => registry.createSession({
    engine: "claude", source: "web", sourceRef: `web:${name}`, sessionKey: `web:${name}`, employee: helper, title: name,
    held: { person, toolset: "held-chat", tools: buildHeldChatTools().map((tool) => tool.name) }, people: [person], noteBehind: [person] as never,
  } as never).id;
  const heldSource = heldChat("held-source");
  markNote(db, heldSource, note);
  const heldGiven = heldChat("held-reader");
  await done("GET", `/api/sessions/${heldSource}`, agent(heldGiven));
  const heldStarted = (await done("POST", "/api/sessions", agent(heldGiven), { prompt: neutral, employee: helper })).id as string;
  await idle();

  return { readByChat, filed, underParent, parentNamed, calledBack, tagged, commented, answered, calendarTold, runTold, heldGiven, heldStarted };
}
