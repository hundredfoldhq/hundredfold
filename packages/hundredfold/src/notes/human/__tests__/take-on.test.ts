import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GATEWAY_TOKEN } from "../../../accounts/__tests__/accounts-harness.js";
import type { Member } from "../../../accounts/__tests__/board-harness.js";
import type { Owner, Seeded } from "../../../accounts/__tests__/operator-world.js";
import type { StartHelper } from "../helper-host.js";

/**
 * specs/025-notes-canvas, T035, FR-031: the operator takes on the words of a job, a hook or a Todo. Every request goes
 * through the real handler over HTTP, and every refusal is asked for.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-take-on-"));

// The built helper is not there to fork from source: the same engine runs in this process.
const helper = vi.hoisted(() => ({ start: undefined as StartHelper | undefined }));
vi.mock("../helper-host.js", async (original) => ({
  ...await original<typeof import("../helper-host.js")>(),
  forkHelper: () => () => helper.start!(),
}));

let world: typeof import("../../../accounts/__tests__/operator-world.js");
let h: Awaited<ReturnType<typeof import("../../../accounts/__tests__/operator-world.js")["startWorld"]>>;
let w: Seeded;
let op: Owner;
let other: Owner;
let member: Member;
let authors: typeof import("../authors.js");
let chatPeople: typeof import("../chat-people.js");
let jobs: typeof import("../../../cron/jobs.js");
let notice: typeof import("../notice.js");
let store: typeof import("../../../work-items/store.js");
let comments: typeof import("../../../work-items/comment-add.js");
let projects: typeof import("../../../work-items/projects.js");
let registry: typeof import("../../../sessions/registry.js");
let identity: typeof import("../../../mcp/identity.js");
let hooks: unknown[] = [];
let notesEnabled = true;

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess();
  world = await import("../../../accounts/__tests__/operator-world.js");
  h = await world.startWorld();
  const config = h.context.getConfig;
  h.context.getConfig = () => ({ ...config(), hooks, gateway: { ...config().gateway, notesEnabled } });
  w = await world.seedWorld(h);
  ({ op, other } = w);
  member = await h.join("mo@example.test", "collaborator");
  authors = await import("../authors.js");
  chatPeople = await import("../chat-people.js");
  jobs = await import("../../../cron/jobs.js");
  notice = await import("../notice.js");
  store = await import("../../../work-items/store.js");
  comments = await import("../../../work-items/comment-add.js");
  projects = await import("../../../work-items/projects.js");
  registry = await import("../../../sessions/registry.js");
  identity = await import("../../../mcp/identity.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

beforeEach(async () => {
  notesEnabled = true;
  hooks = [];
  jobs.saveJobs([]);
  world.forgetChoice(h);
  expect((await world.confirm(h, op)).status).toBe(200);
});

let made = 0;
const job = (prompt: string) => {
  const id = `job-${++made}`;
  return { id, name: `Job ${made}`, enabled: true, schedule: "0 9 * * *", employee: "alice", prompt };
};
/** A job written to the file directly, as a shell would: nobody is recorded for it. */
function onDisk(prompt: string) {
  const one = job(prompt);
  jobs.saveJobs([...jobs.loadJobs(), one]);
  return one;
}
/** A job made in somebody's app. */
async function writtenBy(who: Owner, prompt: string) {
  const one = job(prompt);
  const reply = await world.asOwner(h, who, "POST", "/api/cron", one);
  expect(reply.status, reply.text).toBeLessThan(300);
  return one;
}

const as = (who: { cookie: string }, method: string, url: string, body?: unknown) => h.request(method, url, { cookie: who.cookie, ...(body === undefined ? {} : { body }) });
const list = async (who: { cookie: string } = op) => {
  const reply = await as(who, "GET", "/api/instruction-authors");
  expect(reply.status, reply.text).toBe(200);
  return reply.body.items as Array<Record<string, any>>;
};
const item = async (ref: string, who: { cookie: string } = op) => (await list(who)).find((one) => one.ref === ref);
const own = (kind: string, ref: string, fingerprint: unknown, who: { cookie: string } = op) =>
  as(who, "POST", `/api/instruction-authors/${kind}/${encodeURIComponent(ref)}/own`, { fingerprint });
const todoState = (id: string, who: { cookie: string } = op) => as(who, "GET", `/api/instruction-authors/todo/${id}`);

const rows = () => h.db.prepare("SELECT kind, ref, person, until, fingerprint FROM text_authors ORDER BY id").all();
const counting = (kind: import("../authors.js").TextKind, ref: string, text: import("../authors.js").TextParts) => authors.writersNow(h.db, { kind, ref }, text);
const jobWriters = (one: { id: string; name: string; prompt: string }) => counting("cron", one.id, [one.name, one.prompt]);
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("jobs and hooks", () => {
  it("lists what nobody is recorded for or somebody else wrote, with the whole prompt", async () => {
    world.forgetChoice(h);
    const mine = await writtenBy(op, "Write the report");
    const theirs = await writtenBy(other, "Book the room");
    const unknown = onDisk("Sweep the floor\nthen mop it");
    expect((await list()).map((one) => one.ref)).toEqual([unknown.id]);
    // Before the operator's account is confirmed nobody is kept from anything by an unrecorded writer.
    expect(await item(unknown.id)).toMatchObject({ kind: "cron", name: unknown.name, prompt: unknown.prompt, unrecorded: true, writers: [], stops: false });

    await world.confirm(h, op);
    expect((await list()).map((one) => one.ref)).toEqual([theirs.id, unknown.id]);
    expect(await item(theirs.id)).toMatchObject({ unrecorded: false, writers: ["sam"], stops: true });
    expect(await item(unknown.id)).toMatchObject({ unrecorded: true, writers: [], stops: true });
    expect(jobWriters(mine)).toEqual([op.slot]);
  });

  it("takes one on for the words that were shown, and a chat from before still counts who was there", async () => {
    const one = onDisk("Water the plants");
    const before = registry.createSession({ engine: "claude", source: "cron", sourceRef: "before", employee: "alice" } as never);
    await pause();
    const shown = await item(one.id);
    const reply = await own("cron", one.id, shown!.fingerprint);
    expect([reply.status, reply.body]).toEqual([200, { taken: true }]);
    expect(await item(one.id)).toBeUndefined();
    expect(jobWriters(one)).toEqual([op.slot]);
    const writers = authors.writersOfText(h.db, { kind: "cron", ref: one.id }, [one.name, one.prompt]);
    expect(writers.filter((writer) => writer.until !== null && before.createdAt < writer.until).map((writer) => writer.person)).toEqual(["unrecorded"]);
    // Asked again, it is done already and nothing more is written.
    const held = rows();
    expect((await own("cron", one.id, shown!.fingerprint)).status).toBe(200);
    expect(rows()).toEqual(held);
  });

  it("refuses words that changed between being shown and the click, and shows them as they are", async () => {
    const one = onDisk("Feed the cat");
    const shown = await item(one.id);
    jobs.saveJobs([{ ...one, prompt: "Feed the dog" }]);
    const held = rows();
    const reply = await own("cron", one.id, shown!.fingerprint);
    expect([reply.status, reply.body.item.prompt]).toEqual([409, "Feed the dog"]);
    expect(rows()).toEqual(held);
    expect((await own("cron", one.id, reply.body.item.fingerprint)).status).toBe(200);
  });

  it("does not make another owner's click, before the confirmation, the operator's", async () => {
    world.forgetChoice(h);
    const one = onDisk("Pay the invoice");
    const shown = await item(one.id, other);
    expect((await own("cron", one.id, shown!.fingerprint, other)).status).toBe(200);
    expect(jobWriters(one)).toEqual([other.slot]);
    await world.confirm(h, op);
    expect(await item(one.id)).toMatchObject({ writers: ["sam"], unrecorded: false, stops: true });
    // Somebody else's job may be taken on, once it has been seen.
    expect((await own("cron", one.id, (await item(one.id))!.fingerprint)).status).toBe(200);
    expect(jobWriters(one)).toEqual([op.slot]);
  });

  it("goes back to unrecorded when the file is changed on disk afterwards, and stays so when the old words return", async () => {
    const one = onDisk("Check the locks");
    expect((await own("cron", one.id, (await item(one.id))!.fingerprint)).status).toBe(200);
    jobs.saveJobs([{ ...one, prompt: "Open the locks" }]);
    expect(await item(one.id)).toMatchObject({ prompt: "Open the locks", unrecorded: true, stops: true });
    // As the gateway does when it reads the file again.
    notice.noticeFileTexts({ jobs: jobs.loadJobs() });
    jobs.saveJobs([one]);
    notice.noticeFileTexts({ jobs: jobs.loadJobs() });
    expect(await item(one.id)).toMatchObject({ prompt: "Check the locks", unrecorded: true, stops: true });
  });

  it("is the paired browser's to do before the confirmation, as @operator, and nobody's after", async () => {
    world.forgetChoice(h);
    const paired = { cookie: await world.pairBrowser(h) };
    const one = onDisk("Ring the bell");
    const shown = await item(one.id, paired);
    await world.confirm(h, op);
    expect((await own("cron", one.id, shown!.fingerprint, paired)).status).toBe(404);
    world.forgetChoice(h);
    expect((await own("cron", one.id, shown!.fingerprint, paired)).status).toBe(200);
    expect(jobWriters(one)).toEqual(["@operator"]);
  });

  it("lists a hook once and takes on every kind of event it is set off by", async () => {
    const prompt = "Say it moved";
    hooks = [
      { name: "told", event: ["todo.status_changed", "calendar.block_changed"], action: { spawn: { employee: "alice", prompt } } },
      { name: "told", event: "todo.status_changed", action: { spawn: { employee: "alice", prompt: "Shadowed, so never run" } } },
    ];
    expect(await list()).toEqual([expect.objectContaining({ kind: "board_hook", ref: "told", name: "told", prompt, unrecorded: true, stops: true })]);
    expect((await own("board_hook", "told", (await item("told"))!.fingerprint)).status).toBe(200);
    expect([counting("board_hook", "told", ["told", prompt]), counting("calendar_hook", "told", ["told", prompt])]).toEqual([[op.slot], [op.slot]]);
    expect(await list()).toEqual([]);
  });

  it("lists a hook and a job with no prompt of their own, and takes them on as they are", async () => {
    hooks = [
      { name: "bare", event: "todo.status_changed", action: { spawn: { employee: "alice" } } },
      { name: "tells", event: "todo.status_changed", action: { notify: { connector: "chat", channel: "ops", template: "Moved" } } },
    ];
    const empty = onDisk("");
    expect(await list()).toEqual([
      expect.objectContaining({ kind: "cron", ref: empty.id, prompt: null, unrecorded: true, stops: true }),
      expect.objectContaining({ kind: "board_hook", ref: "bare", prompt: null, unrecorded: true, stops: true }),
    ]);
    for (const [kind, ref] of [["board_hook", "bare"], ["cron", empty.id]]) {
      expect((await own(kind!, ref!, (await item(ref!))!.fingerprint)).status, ref).toBe(200);
    }
    expect([counting("board_hook", "bare", ["bare", null]), counting("cron", empty.id, [empty.name, ""])]).toEqual([[op.slot], [op.slot]]);
    expect(await list()).toEqual([]);
  });

  it("knows no other job, hook or kind, and wants the fingerprint", async () => {
    const one = onDisk("Count the chairs");
    const { fingerprint } = (await item(one.id))!;
    const held = rows();
    for (const [kind, ref] of [["cron", "no-such-job"], ["board_hook", one.id], ["comment", one.id], ["series", one.id]]) {
      expect((await own(kind!, ref!, fingerprint)).status, kind).toBe(404);
    }
    expect((await own("cron", one.id, undefined)).status).toBe(400);
    expect(rows()).toEqual(held);
  });
});

describe("a Todo", () => {
  const unrecordedTodo = (title: string) => store.createWorkItem({ title, body: "Bring tape", status: "backlog", source: "session", department: "ops" });
  const words = (id: string) => [store.getWorkItem(id)!.title, store.getWorkItem(id)!.body];

  it("shows what nobody is recorded for, takes it on, and leaves a chat from before as it was", async () => {
    const todo = unrecordedTodo("Move the desks");
    const comment = comments.addComment({ workItemId: todo.id, body: "Mind the stairs", author: "alice", authorKind: "employee" });
    const before = new Date().toISOString();
    await pause();
    const shown = await todoState(todo.id);
    expect(shown.body).toMatchObject({
      state: "unrecorded",
      texts: [{ kind: "todo", name: "Move the desks", text: "Bring tape" }, { kind: "comment", text: "Mind the stairs" }],
    });
    const reply = await own("todo", todo.id, shown.body.fingerprint);
    expect([reply.status, reply.body]).toEqual([200, { taken: true }]);
    expect((await todoState(todo.id)).body).toEqual({ state: "clear" });
    expect(counting("todo", todo.id, words(todo.id))).toEqual([op.slot]);
    expect(counting("comment", comment.id, ["Mind the stairs"])).toEqual([op.slot]);
    expect(chatPeople.peopleBehindTodo(h.db, todo.id, before)).toContain("unrecorded");
    expect(chatPeople.peopleBehindTodo(h.db, todo.id, null)).not.toContain("unrecorded");
  });

  it("refuses when a comment arrived, or the text changed, between showing and the click", async () => {
    const todo = unrecordedTodo("Paint the door");
    const first = (await todoState(todo.id)).body;
    comments.addComment({ workItemId: todo.id, body: "Use the red", author: "alice", authorKind: "employee" });
    const reply = await own("todo", todo.id, first.fingerprint);
    expect([reply.status, reply.body.todo.texts.map((one: any) => one.text)]).toEqual([409, ["Bring tape", "Use the red"]]);
    h.db.prepare("UPDATE work_items SET body = 'Bring paint' WHERE id = ?").run(todo.id);
    expect((await own("todo", todo.id, reply.body.todo.fingerprint)).status).toBe(409);
    expect((await own("todo", todo.id, (await todoState(todo.id)).body.fingerprint)).status).toBe(200);
  });

  it("covers its project's words, which nobody is recorded for either", async () => {
    const todo = unrecordedTodo("Fill the shelves");
    const project = projects.createProject({ department: "ops", name: "Shelving", description: "Heaviest at the bottom", createdBy: "alice" }).id;
    h.db.prepare("INSERT INTO work_item_projects (work_item_id, project_id, added_at) VALUES (?, ?, 'now')").run(todo.id, project);
    const shown = (await todoState(todo.id)).body;
    expect(shown.texts.at(-1)).toEqual({ kind: "project", name: "Shelving", text: "Heaviest at the bottom" });
    expect((await own("todo", todo.id, shown.fingerprint)).status).toBe(200);
    expect(counting("project", project, ["Shelving", "Heaviest at the bottom"])).toEqual([op.slot]);
  });

  it("is never taken on where somebody else is known to have written", async () => {
    const todo = unrecordedTodo("Sort the post");
    const shown = (await todoState(todo.id)).body;
    const said = await h.as(member, "POST", `/api/member/todos/${todo.id}/comments`, { body: "Mine is the blue one" });
    expect(said.status, said.text).toBeLessThan(300);
    expect((await todoState(todo.id)).body).toEqual({ state: "somebody_else" });
    const held = rows();
    const reply = await own("todo", todo.id, shown.fingerprint);
    expect([reply.status, reply.body.todo]).toEqual([409, { state: "somebody_else" }]);
    expect(rows()).toEqual(held);
  });

  it("is not there for one the operator cannot open", async () => {
    const held = rows();
    for (const id of [w.otherTodo, "OPS-999999"]) {
      expect((await todoState(id)).status).toBe(404);
      expect((await own("todo", id, "anything")).status).toBe(404);
    }
    expect(rows()).toEqual(held);
  });
});

describe("nobody but the operator at their own app", () => {
  it("is answered by any of the three routes", async () => {
    const one = onDisk("Lock up");
    const todo = store.createWorkItem({ title: "Lock the shed", status: "backlog", source: "session", department: "ops" });
    const fingerprint = (await item(one.id))!.fingerprint;
    const todoPrint = (await todoState(todo.id)).body.fingerprint;
    const routes = [
      ["GET", "/api/instruction-authors", undefined],
      ["GET", `/api/instruction-authors/todo/${todo.id}`, undefined],
      ["POST", `/api/instruction-authors/cron/${one.id}/own`, { fingerprint }],
      ["POST", `/api/instruction-authors/todo/${todo.id}/own`, { fingerprint: todoPrint }],
    ] as const;
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "an-agent", employee: "alice" } as never);
    const chat = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id)!,
    };
    const askers = {
      "the gateway's token": { bearer: true },
      "an agent": { bearer: true, headers: chat },
      "an agent holding the operator's cookie": { cookie: op.cookie, headers: chat },
      "a chat that only names itself": { cookie: op.cookie, headers: { "x-hundredfold-session-id": session.id } },
      "the gateway's token with the operator's cookie": { bearer: true, cookie: op.cookie },
      "a page of another origin": { cookie: op.cookie, headers: { "sec-fetch-site": "cross-site" } },
      "another instance owner": { cookie: other.cookie },
      "a board member": { cookie: member.cookie },
    };
    const held = rows();
    for (const [who, asked] of Object.entries(askers)) {
      for (const [method, url, body] of routes) {
        const reply = await h.request(method, url, { ...asked, ...(body ? { body } : {}) });
        // A member is refused as on every route that is not theirs, whether or not there is one.
        expect(reply.status, `${who}: ${method} ${url}`).toBe(who === "a board member" ? 403 : 404);
        expect(reply.text, `${who}: ${method} ${url}`).not.toContain("Lock");
      }
    }
    for (const [method, url, body] of routes) {
      expect([401, 404], `nobody: ${method} ${url}`).toContain((await h.request(method, url, body ? { body } : {})).status);
    }
    notesEnabled = false;
    for (const [method, url, body] of routes) expect((await as(op, method, url, body)).status, `notes off: ${url}`).toBe(404);
    expect(rows()).toEqual(held);
  });
});

describe("who is asking is judged when the body has arrived", () => {
  /** A POST whose body arrives in two parts, with `between` run once the gateway has begun to read it. */
  function slowly(url: string, cookie: string, body: unknown, between: () => Promise<unknown>): Promise<number> {
    const text = JSON.stringify(body);
    const reading = h.bodyReadStarted(url);
    return new Promise((resolve, reject) => {
      const headers = { cookie, "content-type": "application/json", "transfer-encoding": "chunked" };
      const req = http.request(new URL(h.baseUrl + url), { method: "POST", headers }, (res) => {
        res.resume();
        res.on("end", () => void reading.then(() => resolve(res.statusCode!), reject));
      });
      req.on("error", reject);
      req.write(text.slice(0, 5));
      void reading.then(async () => { await between(); req.end(text.slice(5)); }, reject);
    });
  }

  it("refuses another owner where the operator is confirmed while their body is still arriving", async () => {
    world.forgetChoice(h);
    const one = onDisk("Shut the gate");
    const { fingerprint } = (await item(one.id, other))!;
    const held = rows();
    const url = `/api/instruction-authors/cron/${one.id}/own`;
    expect(await slowly(url, other.cookie, { fingerprint }, () => world.confirm(h, op))).toBe(404);
    expect(rows()).toEqual(held);
  });
});

describe("a job that was taken on", () => {
  const ENGINE = { name: "claude", run: async () => ({ sessionId: "e1", result: "done" }), isAlive: () => false, kill: () => {}, killAll: () => {} };

  /** A run as the schedule drives it. */
  async function run(one: ReturnType<typeof job>): Promise<string> {
    const { SessionManager } = await import("../../../sessions/manager.js");
    const { runCronJob } = await import("../../../cron/runner.js");
    const { NOBODY_BEHIND, NOTE_NOBODY } = await import("../../../calendar/privacy/session-people.js");
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as never;
    await pause();
    await runCronJob(one as never, new SessionManager(config, new Map([["claude", ENGINE as never]]), "boot"), config, new Map(), { trigger: "schedule", behind: NOBODY_BEHIND, noteBehind: NOTE_NOBODY });
    return h.db.prepare("SELECT id FROM sessions WHERE source = 'cron' ORDER BY created_at DESC LIMIT 1").pluck().get() as string;
  }

  /** `read_note`, as the chat's tool server calls it. */
  async function read(sessionId: string, noteId: string): Promise<string> {
    const { buildNoteTools } = await import("../../../mcp/note-tools.js");
    const context = { gatewayUrl: h.baseUrl, token: GATEWAY_TOKEN, callerSessionId: sessionId, sessionCapability: identity.ensureSessionCapability(sessionId)! };
    const tool = buildNoteTools().find((one) => one.name === "read_note")!;
    return JSON.stringify(await tool.handler({ path: `people/${noteId}.md` }, context).catch((error: Error) => ({ refused: error.message })));
  }

  const todoOfRun = (sessionId: string) => h.db.prepare("SELECT work_item_id FROM sessions WHERE id = ?").pluck().get(sessionId) as string;

  it("runs, works on the Todo made for that run, and reads the note", async () => {
    const note = (await as(op, "POST", "/api/human-notes", { title: "Marmalade recipe" })).body.note.id as string;
    const one = onDisk("Read the recipe");

    const first = await run(one);
    expect(await read(first, note)).toContain("refused");

    expect((await own("cron", one.id, (await item(one.id))!.fingerprint)).status).toBe(200);
    const second = await run(one);
    const todo = todoOfRun(second);
    expect(todo).not.toBe(todoOfRun(first));
    expect(counting("todo", todo, [one.name, one.prompt])).toEqual([op.slot]);
    expect(await read(second, note)).toContain("Marmalade recipe");
    // The chat from before it was taken on is as it was.
    expect(await read(first, note)).toContain("refused");
  }, 60_000);
});
