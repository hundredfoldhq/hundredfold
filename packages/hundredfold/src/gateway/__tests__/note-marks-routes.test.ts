import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import { clearNotes, makeNote, markNote, notesOf } from "../../calendar/__tests__/note-marks-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * T014 (specs/025-notes-canvas, P8): once a chat has received anything from a person's note, whoever may not read that note
 * reads neither the chat nor what it hands on. Every case runs with no private board on the instance, where the checks for
 * private boards switch themselves off, and again with one.
 */

// Copying a session forks the engine's transcript, which no test session has.
vi.mock("../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

const employee = (name: string, department: string, rank = "employee"): void => fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
  `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: ${rank}\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
employee("insider", "platform");
employee("lead", "platform", "manager");
employee("outsider", "home");

/** A person who is not the operator: the operator's app is, to their notes, somebody else. */
const OTHER = "user:usr_somebody_else";

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let requesters: typeof import("../../calendar/privacy/requesters.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let stopRouting: () => void;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  requesters = await import("../../calendar/privacy/requesters.js");
  marks = await import("../../calendar/privacy/marks.js");
  stopRouting = (await import("../todo-comment-routing.js")).installTodoCommentRouting(context);
}, 60_000);
afterAll(async () => { stopRouting?.(); await stopRouteHarness(); });

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

interface Chat { people?: string[]; actsFor?: string; employee?: string; title?: string; parent?: string }

const chat = (opts: Chat = {}): string => {
  const id = registry.createSession({
    engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: opts.employee ?? "insider",
    ...(opts.people ? { people: opts.people, noteBehind: opts.people } : {}), ...(opts.title ? { title: opts.title } : {}), ...(opts.parent ? { parentSessionId: opts.parent } : {}),
  } as never).id;
  if (opts.actsFor) requesters.recordRequester(db, id, { person: opts.actsFor, source: "started", scopeBoard: null });
  return id;
};
/** A chat that acts for this person with nobody else behind it: the only chat that reads their notes. */
const chatOf = (person: string, opts: Chat = {}): string => chat({ actsFor: person, people: [person], ...opts });
/** A chat that was given something of a note, by whoever. */
const marked = (noteId: string, opts: Chat = {}): string => {
  const id = chat(opts);
  markNote(db, id, noteId);
  return id;
};

const status = async (url: string, from?: string, method = "GET", body?: unknown): Promise<number> =>
  (await call(method, url, body, from ? asSession(from) : {})).status;
const inAnHour = (): string => new Date(Date.now() + 3_600_000).toISOString();
const ids = (rows: unknown): string[] => (rows as Array<{ id?: string; sessionId?: string }>).map((row) => row.sessionId ?? row.id!);

describe.each([["no private board", false], ["a private board", true]])("chats marked by a note, with %s", (_name, withBoard) => {
  beforeEach(() => {
    clearPrivacy(db);
    clearNotes(db);
    if (withBoard) makePrivate(db, "home");
  });

  describe("who reads one", () => {
    it("is nobody who may not read the note: not the operator's app, not an agent, on no route that hands the chat back", async () => {
      const theirs = marked(makeNote(db, { owner: OTHER }));
      const agent = chat();
      for (const url of [`/api/sessions/${theirs}`, `/api/sessions/${theirs}/messages`, `/api/sessions/${theirs}/transcript`, `/api/sessions/${theirs}/children`]) {
        expect(await status(url), url).toBe(404);
        expect(await status(url, agent), url).toBe(404);
      }
      expect(await status(`/api/sessions/${theirs}/duplicate`, undefined, "POST", {})).toBe(404);
      // An agent writes into it no more than it reads it: a file, or any other write.
      const file = { content: Buffer.from("neutral").toString("base64"), filename: "neutral.txt" };
      expect(await status(`/api/sessions/${theirs}/attachments`, agent, "POST", file)).toBe(404);
      expect(await status(`/api/sessions/${theirs}/compact`, agent, "POST", {})).toBe(404);
      expect(notesOf(db, agent)).toEqual([]);
    });

    it("is the note's owner, whoever it is shared with, and nobody once it is taken back", async () => {
      const mine = marked(makeNote(db));
      const shared = makeNote(db, { owner: OTHER, sharedWith: ["@operator"] });
      const sharedChat = marked(shared);
      expect(await status(`/api/sessions/${mine}`)).toBe(200);
      expect(await status(`/api/sessions/${sharedChat}`)).toBe(200);
      db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(shared);
      expect(await status(`/api/sessions/${sharedChat}`)).toBe(404);
    });

    it("needs every note the chat is marked with", async () => {
      const id = marked(makeNote(db));
      markNote(db, id, makeNote(db, { owner: OTHER }));
      expect(await status(`/api/sessions/${id}`)).toBe(404);
    });

    it("answers for a purged note from the row it leaves, and closes a note it does not know to everybody", async () => {
      const mine = marked(makeNote(db, { purged: true }));
      const theirs = marked(makeNote(db, { owner: OTHER, purged: true }));
      const unknown = marked("unknownnote00000");
      expect(await status(`/api/sessions/${mine}`)).toBe(200);
      expect(await status(`/api/sessions/${theirs}`)).toBe(404);
      expect(await status(`/api/sessions/${unknown}`)).toBe(404);
    });

    it("is a chat acting for that person with nobody else behind it, and it takes the mark", async () => {
      const note = makeNote(db);
      const source = marked(note);
      const reader = chatOf("@operator");
      expect(await status(`/api/sessions/${source}/messages`, reader)).toBe(200);
      expect(notesOf(db, reader)).toEqual([note]);

      const notThese = [
        chat({ actsFor: "@operator", people: ["@operator", OTHER] }), // somebody else is behind it
        chat({ people: ["@operator"] }), // acts for nobody
        chatOf(OTHER), // another person's
      ];
      const onOneBoard = chat({ people: ["@operator"] });
      requesters.recordRequester(db, onOneBoard, { person: "@operator", source: "dispatch", scopeBoard: "home" });
      for (const other of [...notThese, onOneBoard]) {
        expect(await status(`/api/sessions/${source}/messages`, other), other).toBe(404);
        expect(notesOf(db, other)).toEqual([]);
      }
    });

    it("always includes itself", async () => {
      const id = marked(makeNote(db, { owner: OTHER }));
      expect(await status(`/api/sessions/${id}`, id)).toBe(200);
    });

    it("follows the note's rules in the notice on a reply", async () => {
      const told = async (note: string, from: string) => {
        const reply = await call("POST", `/api/sessions/${marked(note, { parent: from })}/stop`, {}, asSession(from));
        expect(reply.status).toBe(200);
        return reply.body.privateNotice ?? "";
      };
      expect(await told(makeNote(db, { owner: OTHER }), chat({ employee: "lead" }))).not.toContain("PRIVATE NOTE");
      // One that may read it, and one already marked with it though it may not.
      expect(await told(makeNote(db), chatOf("@operator", { employee: "lead" }))).toContain("PRIVATE NOTE");
      const theirs = makeNote(db, { owner: OTHER });
      expect(await told(theirs, marked(theirs, { employee: "lead" }))).toContain("PRIVATE NOTE");
    });

    it("says so on a reply that carries it, and never the note's title", async () => {
      const note = makeNote(db, { title: "Heron merger" });
      const reply = await call("GET", `/api/sessions/${marked(note)}`, undefined, asSession(chatOf("@operator")));
      expect(reply.body.privateNotice).toContain("PRIVATE NOTE");
      expect(JSON.stringify(reply.body)).not.toContain("Heron");
    });
  });

  describe("lists, search and copies", () => {
    const listed = async (url: string, from?: string): Promise<string[]> => {
      const reply = await call("GET", url, undefined, from ? asSession(from) : {});
      expect(reply.status, url).toBe(200);
      return ids(reply.body.sessions ?? reply.body.results ?? reply.body);
    };

    it("leave out a chat the reader may not read", async () => {
      const theirs = marked(makeNote(db, { owner: OTHER }), { title: "zebrafinch theirs" });
      const mine = marked(makeNote(db), { title: "zebrafinch mine" });
      registry.insertMessage(theirs, "user", "quokka words");
      registry.insertMessage(mine, "user", "quokka words");
      for (const url of ["/api/sessions?limit=0", "/api/search/sessions?text=zebrafinch", "/api/search/messages?q=quokka"]) {
        const found = await listed(url);
        expect(found, url).toContain(mine);
        expect(found, url).not.toContain(theirs);
      }
    });

    it("leave a marked chat out of an agent's, even one it may read, unless it is named", async () => {
      const source = marked(makeNote(db), { title: "zebrafinch" });
      registry.insertMessage(source, "user", "quokka words");
      const agent = chatOf("@operator");
      for (const url of ["/api/sessions?limit=0", "/api/search/sessions?text=zebrafinch", "/api/search/messages?q=quokka"]) {
        expect(await listed(url, agent), url).not.toContain(source);
      }
      expect(notesOf(db, agent)).toEqual([]);
      expect(await listed(`/api/sessions?idPrefix=${source.slice(0, 8)}`, agent)).toContain(source);
      expect(notesOf(db, agent)).not.toEqual([]);
    });

    it("mark a copy with everything its source is marked with", async () => {
      const note = makeNote(db);
      const source = marked(note, { people: ["@operator"] });
      db.prepare("UPDATE sessions SET engine_session_id = 'thread-1' WHERE id = ?").run(source);
      const reply = await call("POST", `/api/sessions/${source}/duplicate`, {});
      expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
      expect(notesOf(db, reply.body.id)).toEqual([note]);
    });
  });

  describe("handing on", () => {
    let note: string;
    let sender: string;
    beforeEach(() => {
      note = makeNote(db);
      sender = marked(note, { actsFor: "@operator", people: ["@operator"] });
    });

    it("marks who a message, a spawn and a delegation go to", async () => {
      const messaged = chat();
      await call("POST", `/api/sessions/${messaged}/message`, { message: "from the note" }, asSession(sender));
      const spawned = await call("POST", "/api/sessions", { prompt: "from the note", employee: "insider", parentSessionId: sender }, asSession(sender));
      const delegated = await call("POST", "/api/delegations", { task: "from the note", employee: "insider" }, asSession(sender));
      expect([spawned.status, delegated.status]).toEqual([201, 201]);
      for (const target of [messaged, spawned.body.id, delegated.body.sessionId]) expect(notesOf(db, target), target).toEqual([note]);
    });

    it("marks who it gives words to before anything is told of them: a message, a file, a message for later", async () => {
      const [messaged, filed, later] = [chat(), chat({ parent: sender }), chat()];
      const told: Array<[string, string[]]> = [];
      const events: Record<string, string> = { "queue:updated": messaged, "session:attachment": filed, "scheduled-messages:updated": later };
      const emit = context.emit;
      context.emit = (event: string) => { if (event in events) told.push([event, notesOf(db, events[event])]); };
      try {
        await call("POST", `/api/sessions/${messaged}/message`, { message: "from the note" }, asSession(sender));
        const file = { content: Buffer.from("x").toString("base64"), filename: "a.txt", caption: "from the note" };
        await call("POST", `/api/sessions/${filed}/attachments`, file, asSession(sender));
        await call("POST", `/api/sessions/${later}/scheduled-messages`, { message: "from the note", sendAt: inAnHour() }, asSession(sender));
      } finally {
        context.emit = emit;
      }
      for (const event of Object.keys(events)) expect(told.find(([name]) => name === event), event).toEqual([event, [note]]);
    });

    it("marks who it rewrites a waiting message for", async () => {
      const target = chat();
      const made = await call("POST", `/api/sessions/${target}/scheduled-messages`, { message: "hello", sendAt: inAnHour() }, asSession(sender));
      db.prepare("DELETE FROM session_note_marks WHERE session_id = ?").run(target);
      const edited = await call("PATCH", `/api/scheduled-messages/${made.body.scheduledMessage.id}`, { message: "from the note" }, asSession(sender));
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(notesOf(db, target)).toEqual([note]);
    });

    it("marks nothing by a request that is refused: none of the note reached the chat", async () => {
      const target = chat({ parent: sender });
      const words = { message: "from the note" };
      const refused: Array<[string, string, unknown]> = [
        ["PATCH", `/api/sessions/${target}`, { title: "from the note" }],
        ["PUT", `/api/sessions/${target}`, { title: "from the note" }],
        ["PATCH", `/api/sessions/${target}/queue/qi_none`, words],
        ["POST", `/api/sessions/${target}/message`, { message: "" }],
        ["POST", `/api/sessions/${target}/message`, { ...words, delivery: "whenever" }],
        ["POST", `/api/sessions/${target}/attachments`, { caption: "from the note" }],
        ["POST", `/api/sessions/${target}/scheduled-messages`, { ...words, sendAt: "2001-01-01T00:00:00Z" }],
      ];
      for (const [method, url, body] of refused) {
        expect(await status(url, sender, method, body), `${method} ${url}`).toBeGreaterThanOrEqual(400);
        expect(notesOf(db, target), `${method} ${url}`).toEqual([]);
      }
    });

    /** A Todo whose delegate is live on it, delegated to by a chat that read no note. */
    const liveDelegate = async (): Promise<{ workItemId: string; sessionId: string }> =>
      (await call("POST", "/api/delegations", { task: "a task", employee: "insider" }, asSession(chat()))).body;

    it("marks a live chat a task is delegated into before the task is stored there", async () => {
      const live = await liveDelegate();
      // The brief is first stored in the outbox: how many marks the chat had as it was.
      db.exec("CREATE TEMP TABLE seen (marks INTEGER)");
      db.exec(`CREATE TEMP TRIGGER see AFTER INSERT ON callback_deliveries WHEN NEW.target_session_id = '${live.sessionId}' AND NEW.payload LIKE '%from the note%'
        BEGIN INSERT INTO seen SELECT COUNT(*) FROM session_note_marks WHERE session_id = NEW.target_session_id; END`);
      try {
        const again = await call("POST", "/api/delegations", { task: "from the note", employee: "insider", workItemId: live.workItemId }, asSession(sender));
        expect(again.body.sessionId, JSON.stringify(again.body)).toBe(live.sessionId);
        expect(db.prepare("SELECT marks FROM seen").pluck().all()).toEqual([1]);
      } finally {
        db.exec("DROP TRIGGER see");
        db.exec("DROP TABLE seen");
      }
    });

    it("delivers none of the words when the mark can't be written", async () => {
      const [target, filed, waiting] = [chat(), chat({ parent: sender }), chat()];
      const made = await call("POST", `/api/sessions/${waiting}/scheduled-messages`, { message: "hello", sendAt: inAnHour() }, asSession(sender));
      const live = await liveDelegate();
      db.prepare("DELETE FROM session_note_marks WHERE session_id = ?").run(waiting);
      const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
      const held = () => [
        "SELECT COUNT(*) FROM messages WHERE content LIKE '%from the note%'",
        "SELECT COUNT(*) FROM queue_items WHERE prompt LIKE '%from the note%'",
        "SELECT COUNT(*) FROM scheduled_messages WHERE message LIKE '%from the note%'",
        "SELECT COUNT(*) FROM callback_deliveries WHERE payload LIKE '%from the note%'",
        "SELECT COUNT(*) FROM sessions WHERE title LIKE '%from the note%'",
      ].map((sql) => db.prepare(sql).pluck().get());
      const before = held();
      const words = { message: "from the note" };
      const sends: Array<[string, string, unknown]> = [
        ["POST", `/api/sessions/${target}/message`, words],
        ["POST", `/api/sessions/${filed}/attachments`, { content: "eA==", filename: "a.txt", caption: "from the note" }],
        ["POST", `/api/sessions/${target}/scheduled-messages`, { ...words, sendAt: inAnHour() }],
        ["PATCH", `/api/scheduled-messages/${made.body.scheduledMessage.id}`, words],
        ["POST", "/api/sessions", { prompt: "from the note", employee: "insider" }],
        ["POST", "/api/delegations", { task: "from the note", employee: "insider" }],
        ["POST", "/api/delegations", { task: "from the note", employee: "insider", workItemId: live.workItemId }],
      ];
      db.exec("CREATE TEMP TRIGGER no_marks BEFORE INSERT ON session_note_marks BEGIN SELECT RAISE(ABORT, 'marks cannot be written'); END");
      try {
        for (const [method, url, body] of sends) expect(await status(url, sender, method, body), `${method} ${url}`).toBeGreaterThanOrEqual(500);
        await call("POST", `/api/work-items/${todo}/comments`, { body: "@route-worker from the note" }, asSession(sender));
        expect(held()).toEqual(before);
      } finally {
        db.exec("DROP TRIGGER no_marks");
      }
    });

    it("marks who a message is scheduled for, and shows the waiting message to nobody else", async () => {
      const target = chat();
      const made = await call("POST", `/api/sessions/${target}/scheduled-messages`, { message: "from the note", sendAt: inAnHour() }, asSession(sender));
      expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
      expect(notesOf(db, target)).toEqual([note]);
      const agent = chat();
      expect(await status(`/api/sessions/${target}/scheduled-messages`, agent)).toBe(404);
    });

    it("marks a chat it tags in a comment", async () => {
      const principal = await import("../remote-mcp/principal.js");
      const anchor = principal.ensureRemoteMcpAnchor(`tag${Math.random()}@example.com`, "codex").id;
      markNote(db, anchor, note);
      const target = chat();
      const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
      const comment = await call("POST", `/api/work-items/${todo}/comments`, { body: `~${target.slice(0, 8)} from the note` }, asSession(anchor));
      expect(comment.status, JSON.stringify(comment.body)).toBeLessThan(300);
      expect(db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND payload LIKE '%from the note%'").pluck().get(target)).toBe(1);
      expect(notesOf(db, target)).toEqual([note]);
    });

    it("marks every chat that gets a delegation's words: the delegate, and another chat named as parent", async () => {
      const parent = chat();
      const made = await call("POST", "/api/delegations", { task: "from the note", employee: "insider", parentSessionId: parent }, asSession(sender));
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      for (const target of [parent, made.body.sessionId]) expect(notesOf(db, target), target).toEqual([note]);
      // The card that quotes the task is stored with the mark or not at all.
      const unmarkable = chat();
      db.exec(`CREATE TEMP TRIGGER refuse BEFORE INSERT ON session_note_marks WHEN NEW.session_id = '${unmarkable}'
        BEGIN SELECT RAISE(ABORT, 'the mark cannot be written'); END`);
      try {
        await call("POST", "/api/delegations", { task: "from the note", employee: "insider", parentSessionId: unmarkable }, asSession(sender));
        expect(db.prepare("SELECT content FROM messages WHERE session_id = ?").pluck().all(unmarkable)).toEqual([]);
      } finally {
        db.exec("DROP TRIGGER refuse");
      }
      const live = await liveDelegate();
      const again = chat();
      const landed = await call("POST", "/api/delegations", { task: "from the note", employee: "insider", workItemId: live.workItemId, parentSessionId: again }, asSession(sender));
      expect(landed.body.sessionId, JSON.stringify(landed.body)).toBe(live.sessionId);
      for (const target of [again, live.sessionId]) expect(notesOf(db, target), target).toEqual([note]);
    });

    it.each(["their live chat", "a new chat"])("marks who is told the answer to its question, its own chat gone: the owner's %s", async (where) => {
      const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
      (await import("../../work-items/assignment.js")).assignWorkItem(todo, "route-worker", "platform", "operator");
      (await import("../../decisions/service.js")).setDecisionContextProvider(() => context);
      const { linkSession } = await import("../../work-items/store.js");
      const asker = chat({ employee: "route-worker" });
      markNote(db, asker, note);
      linkSession(todo, asker, "operator", "execute");
      (await import("../../work-items/transitions.js")).transition(todo, "executing", "operator", {});
      const asked = await call("POST", "/api/decisions", { workItemId: todo, question: "from the note?", options: [{ label: "yes" }, { label: "no" }] }, asSession(asker));
      expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300);
      registry.updateSession(asker, { archivedAt: new Date().toISOString() } as never);
      if (where === "their live chat") {
        const live = chat({ employee: "route-worker" });
        registry.updateSession(live, { status: "running" });
        linkSession(todo, live, "operator", "execute");
      }
      const id = (asked.body.id ?? asked.body.decision.id) as string;
      const answered = await call("POST", `/api/decisions/${id}/answer`, { option: 1, surface: "todo" });
      expect(answered.status, JSON.stringify(answered.body)).toBeLessThan(300);
      // Whoever is told: the outbox row for a live chat, the first message of a new one.
      const reached = db.prepare(`SELECT target_session_id FROM callback_deliveries WHERE payload LIKE @said AND target_session_id <> @asker
        UNION SELECT session_id FROM messages WHERE content LIKE @said AND session_id <> @asker`).pluck().all({ said: `%Decision ${id} answered%`, asker }) as string[];
      expect(reached.length, "somebody was told").toBeGreaterThan(0);
      for (const target of reached) expect(notesOf(db, target), target).toEqual([note]);
    });

    it("marks who the gateway delivers its words to", () => {
      const parent = chat();
      registry.claimSessionDelivery({
        targetSessionId: parent, sourceKind: "session", sourceId: sender, sourceAttempt: "a1", sourceOutcome: "completed", sourceVersion: 1,
        deliveryKind: "child-callback", payload: { message: "done", displayMessage: "done" },
      } as never);
      expect(notesOf(db, parent)).toEqual([note]);
    });

    it("marks who a comment of its wakes, a new chat included, and who its reply reaches", async () => {
      const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
      const comment = await call("POST", `/api/work-items/${todo}/comments`, { body: "@route-worker from the note" }, asSession(sender));
      expect(comment.status, JSON.stringify(comment.body)).toBeLessThan(300);
      const sessions = registry.listSessionsByWorkItem(todo).map((session) => session.id);
      expect(sessions).toHaveLength(1);
      expect(notesOf(db, sessions[0]!)).toEqual([note]);

      // The woken chat's own comment, answered by the marked chat, goes back with the mark.
      const asked = chat({ employee: "route-worker" });
      const question = await call("POST", `/api/work-items/${todo}/comments`, { body: "which day" }, asSession(asked));
      await call("POST", `/api/work-items/${todo}/comments`, { body: "from the note", parentCommentId: question.body.comment.id }, asSession(sender));
      expect(notesOf(db, asked)).toEqual([note]);
    });

    it("marks a skip-level manager's chat, which is told the task", async () => {
      const manager = chat({ employee: "lead" });
      registry.updateSession(manager, { status: "running" });
      const from = marked(note, { employee: "outsider" });
      const delegated = await call("POST", "/api/delegations", { task: "from the note", employee: "insider" }, asSession(from));
      expect(delegated.status, JSON.stringify(delegated.body)).toBe(201);
      expect(notesOf(db, manager)).toEqual([note]);
      registry.updateSession(manager, { status: "idle" });
    });

    it("marks the chat a delegation made and then could not link, which holds the task all the same", async () => {
      db.exec("CREATE TRIGGER no_link BEFORE UPDATE OF work_item_id ON sessions BEGIN SELECT RAISE(ABORT, 'no link'); END");
      try {
        const halted = await call("POST", "/api/delegations", { task: "from the note", employee: "insider" }, asSession(sender));
        expect(halted.status, JSON.stringify(halted.body)).toBe(500);
        expect(notesOf(db, halted.body.sessionId)).toEqual([note]);
      } finally {
        db.exec("DROP TRIGGER no_link");
      }
    });

    it("hands the mark on through every chat it reaches", async () => {
      const [second, third] = [chat(), chat()];
      await call("POST", `/api/sessions/${second}/message`, { message: "one" }, asSession(sender));
      await call("POST", `/api/sessions/${third}/message`, { message: "two" }, asSession(second));
      expect(notesOf(db, third)).toEqual([note]);
    });
  });

  describe("writing into a chat that may not be read", () => {
    it("stops a chat a note closes to it where it started it, however far down, and otherwise finds none", async () => {
      const note = makeNote(db, { owner: OTHER });
      const above = chatOf("@operator");
      const below = marked(note, { parent: chat({ parent: above }) });
      expect(await status(`/api/sessions/${below}/stop`, above, "POST", {})).toBe(200);
      expect(await status(`/api/sessions/${below}/stop`, chatOf("@operator"), "POST", {})).toBe(404);
    });

    const delivered = (sessionId: string): number =>
      db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(sessionId) as number;
    const newTodo = async (): Promise<string> =>
      (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;

    it("is refused to a delegation that would land its task in the Todo's live chat", async () => {
      const live = (await call("POST", "/api/delegations", { task: "a task", employee: "insider" }, asSession(chat()))).body;
      markNote(db, live.sessionId, makeNote(db, { owner: OTHER }));
      const before = delivered(live.sessionId);
      const again = await call("POST", "/api/delegations", { task: "another task", employee: "insider", workItemId: live.workItemId }, asSession(chat()));
      expect([again.status, again.body.code], JSON.stringify(again.body)).toEqual([409, "private_session"]);
      expect(delivered(live.sessionId)).toBe(before);
    });

    // Only the operator tags a chat, and these notes are somebody else's.
    it("finds no chat to tag in a comment, as for an id that names none", async () => {
      const theirs = marked(makeNote(db, { owner: OTHER }));
      const todo = await newTodo();
      const tag = async (id: string): Promise<[number, string]> => {
        const reply = await call("POST", `/api/work-items/${todo}/comments`, { body: `~${id} look here` });
        const { id: _id, createdAt: _at, updatedAt: _edited, body: _body, ...rest } = reply.body.comment ?? {};
        return [reply.status, JSON.stringify(rest)];
      };
      // An archived one too, which a tag the writer may deliver is refused for, saying why.
      const archived = marked(makeNote(db, { owner: OTHER }));
      registry.updateSession(archived, { archivedAt: new Date().toISOString() } as never);
      for (const id of [theirs, archived]) expect(await tag(id.slice(0, 8))).toEqual(await tag("00000000"));
      expect(delivered(theirs)).toBe(0);
    });

    it("is not done by a tag in a comment that is stored without a route asking", async () => {
      const { addComment } = await import("../../work-items/comment-add.js");
      const theirs = marked(makeNote(db, { owner: OTHER }));
      const readable = chat();
      const todo = await newTodo();
      addComment({ workItemId: todo, body: `~${theirs.slice(0, 8)} and ~${readable.slice(0, 8)} look here`, author: "operator", authorKind: "operator" });
      expect([delivered(readable), delivered(theirs)]).toEqual([1, 0]);
    });
  });

  describe("a run's words", () => {
    /** A scheduler run on the operator's calendar whose session is marked, with a block and a recorded change it gave a reason for. */
    async function markedRun(noteId: string) {
      const n = Math.random().toString(36).slice(2, 10);
      const run = { id: `run_note_${n}`, block: `blk_note_${n}`, session: marked(noteId), owner: "@operator", summary: `heron summary ${n}` };
      const at = new Date().toISOString();
      db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id, summary) VALUES (?, ?, 'manual', 'applied', 'f', ?, ?, ?)")
        .run(run.id, run.owner, at, run.session, run.summary);
      db.prepare(`INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, run_id, reason, created_at, updated_at)
        VALUES (?, 'OPS-1', ?, '2027-01-04T09:00:00.000Z', '2027-01-04T10:00:00.000Z', 'run', ?, 'quokka reason', ?, ?)`).run(run.block, run.owner, run.id, at, at);
      db.prepare("INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, reason) VALUES (?, ?, ?, ?, 'run', 'config', 'config', 'quokka reason')")
        .run(`chg_note_${n}`, run.owner, at, `run:${run.id}`);
      // What it was shown. With a private board, the words of a run with nothing recorded are given to nobody.
      (await import("../../calendar/runs/store.js")).recordRunTodos(db, run.id, ["OPS-1"]);
      return run;
    }

    const modules = async () => ({
      replies: await import("../../calendar/privacy/calendar-replies.js"),
      recent: await import("../../calendar/recent-changes.js"),
      routes: await import("../../calendar/runs/routes.js"),
      earlier: await import("../../calendar/runs/earlier-words.js"),
      readable: await import("../../calendar/privacy/readable.js"),
      words: await import("../../calendar/privacy/run-words.js"),
    });

    /** Each place that hands a run's words to a reader, with what it gave. */
    async function wordsFor(run: Awaited<ReturnType<typeof markedRun>>, reader: import("../../calendar/privacy/readable.js").Reader) {
      const { replies, recent, routes, readable, words } = await modules();
      const visibility = new readable.Visibility(db, reader);
      const record = { id: run.id, sessionId: run.session, summary: "quokka summary", changes: [], rejected: [], atRisk: [] };
      return {
        block: replies.blockReason(db, visibility, run.block, "quokka reason", words.runHearer(db, visibility, new Set())).reason,
        change: recent.recentChanges(db, visibility, { owner: run.owner, limit: 200, since: null, source: null }, new Set())
          .find((change) => change.actor === `run:${run.id}`)?.reason,
        record: routes.runView(visibility, record as never, new Set(), words.runHearer(db, visibility, new Set())).summary,
      };
    }

    const APP = { kind: "person" as const, slots: ["@operator"], owner: true };

    /** The reason on the run's block as the calendar itself answers a chat. Other tests' blocks are on the same days. */
    const calendarFor = async (sessionId: string, block: string): Promise<string | undefined> => {
      const reply = await call("GET", "/api/calendar?owner=@operator&from=2027-01-04&to=2027-01-05", undefined, asSession(sessionId));
      expect(reply.status).toBe(200);
      return (reply.body.blocks as Array<{ id: string; reason: string }>).find((one) => one.id === block)?.reason;
    };

    it("go to nobody who may not read the note its session is marked with", async () => {
      const run = await markedRun(makeNote(db, { owner: OTHER }));
      expect(await wordsFor(run, APP)).toEqual({ block: "", change: null, record: null });
      const agent = chat();
      expect(await wordsFor(run, { kind: "session", sessionId: agent, employee: "insider" })).toEqual({ block: "", change: null, record: null });
      expect(await calendarFor(agent, run.block)).toBe("");
      for (const url of ["/api/calendar/runs?owner=@operator", `/api/calendar/runs/${run.id}`]) {
        expect(JSON.stringify((await call("GET", url)).body), url).not.toContain(run.summary);
      }
      expect(notesOf(db, agent)).toEqual([]);
    });

    it("go to the note's reader, and mark a chat that is given them", async () => {
      const note = makeNote(db);
      const run = await markedRun(note);
      const words = { block: "quokka reason", change: "quokka reason", record: "quokka summary" };
      expect(await wordsFor(run, APP)).toEqual(words);
      for (const url of ["/api/calendar/runs?owner=@operator", `/api/calendar/runs/${run.id}`]) {
        expect(JSON.stringify((await call("GET", url)).body), url).toContain(run.summary);
      }
      const reader = chatOf("@operator");
      expect(await wordsFor(run, { kind: "session", sessionId: reader, employee: "insider" })).toEqual(words);
      expect(notesOf(db, reader)).toEqual([note]);
      const another = chatOf("@operator");
      expect(await calendarFor(another, run.block)).toBe("quokka reason");
      expect(notesOf(db, another)).toEqual([note]);
    });

    it("keep the note in a reply's notice when it is written again for what else the reply carries", async () => {
      const { routeNotice } = await import("../../calendar/privacy/notice.js");
      const { armPrivateNotice } = await import("../private-notice.js");
      const run = await markedRun(makeNote(db));
      makePrivate(db, "home");
      // A route names the run's session in no field of its reply, only to the notice it writes itself.
      const reply = routeNotice(db, { sessions: [{ id: run.session }], boards: ["home"] });
      const res = {} as { __annotate?: (data: unknown) => { privateNotice: string } };
      armPrivateNotice(res as never, { method: "GET", pathname: "/api/calendar" } as never);
      expect(res.__annotate!(reply).privateNotice).toMatch(/PRIVATE BOARD "home".*PRIVATE NOTE/);
    });

    it("reach a later run only where the calendar's owner may read the note, and mark that run", async () => {
      const { earlier, readable } = await modules();
      const visibility = () => new readable.Visibility(db, APP);
      const given = async (noteId: string) => {
        const from = await markedRun(noteId);
        const to = { runId: (await markedRun(noteId)).id, sessionId: chat() };
        const reason = earlier.earlierReasons(db, visibility(), to)({ runId: from.id, reason: "quokka reason" }).reason;
        return { reason, marks: notesOf(db, to.sessionId) };
      };
      const mine = makeNote(db);
      expect(await given(mine)).toEqual({ reason: "quokka reason", marks: [mine] });
      expect(await given(makeNote(db, { owner: OTHER }))).toEqual({ reason: "", marks: [] });
    });
  });

  describe("what a run or a log says of a chat", () => {
    it("is no earlier reason on a block for somebody kept from any note, a run they may hear included", async () => {
      const { runView } = await import("../../calendar/runs/routes.js");
      const { Visibility } = await import("../../calendar/privacy/readable.js");
      const { runHearer } = await import("../../calendar/privacy/run-words.js");
      const run = { id: "run_plain", sessionId: chat(), summary: "quokka summary", rejected: [], atRisk: [], changes: [{ todoId: "OPS-1", before: { reason: "quokka reason" }, after: {}, why: "" }] };
      const before = () => {
        const visibility = new Visibility(db, { kind: "person", slots: ["@operator"], owner: true });
        return (runView(visibility, run as never, new Set(), runHearer(db, visibility, new Set())).changes[0] as unknown as { before: { reason: string } }).before.reason;
      };
      marked(makeNote(db));
      expect(before()).toBe("quokka reason");
      marked(makeNote(db, { owner: OTHER }));
      expect(before()).toBe("");
    });

    it("names no chat the operator may not read: not a start in the board walk's log, not a delivery given up on", async () => {
      const [open, closed] = [chat({ title: "kestrel plan" }), marked(makeNote(db, { owner: OTHER }), { title: "quokka plan" })];
      for (const target of [open, closed]) {
        const { delivery } = registry.claimSessionDelivery({
          targetSessionId: target, sourceKind: "heartbeat", sourceId: target, sourceAttempt: "a1", sourceOutcome: "completed", sourceVersion: 1,
          deliveryKind: "heartbeat", payload: { message: `words for ${target}`, displayMessage: "words" },
        } as never);
        db.prepare("UPDATE callback_deliveries SET status = 'dead_letter', dead_lettered_at = 1 WHERE id = ?").run(delivery.id);
      }
      for (const url of ["/api/auto-dispatch/sessions", "/api/callback-deliveries/dead-letter"]) {
        const reply = JSON.stringify((await call("GET", url)).body);
        expect(reply, url).toContain(open);
        expect(reply, url).not.toContain(closed);
      }
    });
  });

  describe("a connector's one lasting chat", () => {
    const START = Date.parse("2027-01-04T09:00:00.000Z");
    afterEach(() => { vi.useRealTimers(); });

    it("hands a note on for an hour after it last read it, and stays closed itself", async () => {
      const principal = await import("../remote-mcp/principal.js");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(START);
      const anchor = principal.ensureRemoteMcpAnchor(`note${Math.random()}@example.com`, "codex").id;
      const note = makeNote(db, { owner: OTHER });
      markNote(db, anchor, note);
      const handedTo = (): string[] => { const to = chat(); marks.inheritMarks(db, anchor, to); return notesOf(db, to); };
      vi.setSystemTime(START + 59 * 60_000);
      expect(handedTo()).toEqual([note]);
      vi.setSystemTime(START + 61 * 60_000);
      expect(handedTo()).toEqual([]);
      expect(await status(`/api/sessions/${anchor}`)).toBe(404);
    });
  });

  it("closes a terminal or a voice call already open on it", async () => {
    const { watchSession } = await import("../../calendar/privacy/session-watch.js");
    const id = chat();
    let closed = false;
    const watch = watchSession(id, () => ({ kind: "person", slots: ["@operator"], owner: true }), () => { closed = true; });
    expect(watch.open()).toBe(true);
    markNote(db, id, makeNote(db, { owner: OTHER }));
    expect(watch.open()).toBe(false);
    expect(closed).toBe(true);
  });
});
