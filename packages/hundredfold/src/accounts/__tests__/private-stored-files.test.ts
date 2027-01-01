import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, BoardReply } from "./board-harness.js";
import { asOwner, seedWorld, startWorld, type Owner, type Seeded } from "./operator-world.js";
import { makePersonalEmployee, reloadOrg } from "./personal-world.js";

/**
 * A file a session stores may hold what that session read: where its chat is closed, the file is one of it, and a chat
 * the file is stored into takes the session's marks first.
 */

let h: BoardHarness;
let w: Seeded;

interface Stored { id: string; filename: string; path: string | null }
type Shape = "json" | "multipart";

const NOBODY = "00000000-0000-4000-8000-000000000000";

const headersOf = async (session: string): Promise<Record<string, string>> => {
  const identity = await import("../../mcp/identity.js");
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: session,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session),
  };
};
const asSession = async (session: string, url: string): Promise<BoardReply> => h.request("GET", url, { bearer: true, headers: await headersOf(session) });

let named = 0;
async function store(session: string, shape: Shape, fields: Record<string, string> = {}): Promise<BoardReply> {
  const filename = `stored-${++named}.txt`;
  const opts = { bearer: true, headers: await headersOf(session) };
  if (shape === "json") return h.request("POST", "/api/files", { ...opts, body: { filename, content: Buffer.from("words").toString("base64"), ...fields } });
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  form.set("file", new Blob(["words"]), filename);
  return h.request("POST", "/api/files", { ...opts, rawBody: form });
}
const stored = async (session: string, shape: Shape, fields: Record<string, string> = {}): Promise<Stored> => {
  const made = await store(session, shape, fields);
  expect(made.status, made.text).toBe(201);
  return made.body;
};

const chat = async (marks: string[] = [], employee = "alice"): Promise<string> => {
  const { createSession } = await import("../../sessions/registry.js");
  const { recordMarks } = await import("../../calendar/privacy/marks.js");
  const { id } = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee, people: ["@operator"] } as never);
  recordMarks(h.db, id, marks);
  return id;
};
const marksOf = (session: string): string[] => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(session) as string[];
const rows = (): number => h.db.prepare("SELECT COUNT(*) FROM files").pluck().get() as number;
const onDisk = (): string[] => ["uploads", "files"].flatMap((root) => {
  const at = path.join(h.home, root);
  return fs.existsSync(at) ? fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)) : [];
}).sort();

/** Whether an owner gets the file by its id, its description, its path and the list: all four, or none. */
async function reaches(who: Owner, file: Stored): Promise<boolean> {
  const at = path.relative(h.home, file.path ?? path.join(h.home, "files", file.id, file.filename)).split(path.sep).join("/");
  const get = async (url: string) => (await asOwner(h, who, "GET", url)).status;
  const statuses = [await get(`/api/files/${file.id}`), await get(`/api/files/${file.id}/meta`), await get(`/api/files/read?path=${at}`)];
  const listed = (await asOwner(h, who, "GET", "/api/files")).body.some((one: Stored) => one.id === file.id);
  expect(statuses, file.filename).toEqual(Array(3).fill(listed ? 200 : 404));
  return listed;
}
const readers = async (file: Stored): Promise<boolean[]> => [await reaches(w.op, file), await reaches(w.other, file)];

beforeAll(async () => {
  h = await startWorld();
  w = await seedWorld(h);
}, 240_000);
afterAll(async () => { await h.close(); });

describe.each<Shape>(["json", "multipart"])("a file stored (%s) by a session that holds a private board", (shape) => {
  it("with no chat named, is one of the session's own", async () => {
    const by = await chat([w.opBoard]);
    const file = await stored(by, shape);
    expect(await readers(file)).toEqual([true, false]);
    expect((await asSession(by, `/api/files/${file.id}`)).status).toBe(200);
    expect((await asSession(w.openChat, `/api/files/${file.id}`)).status).toBe(404);
  });

  it("into an open chat, closes that chat before the file is there", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    h.db.exec(`CREATE TRIGGER test_marked_first BEFORE INSERT ON files WHEN NOT EXISTS (SELECT 1 FROM session_private_marks WHERE session_id = '${into}')
      BEGIN SELECT RAISE(ABORT, 'stored before the mark'); END`);
    let file: Stored;
    try {
      file = await stored(by, shape, { sessionId: into });
    } finally {
      h.db.exec("DROP TRIGGER test_marked_first");
    }
    expect(marksOf(into)).toEqual([w.opBoard]);
    expect(await readers(file)).toEqual([true, false]);
    expect((await asOwner(h, w.other, "GET", `/api/sessions/${into}`)).status).toBe(404);
    expect((await asOwner(h, w.op, "GET", `/api/sessions/${into}`)).status).toBe(200);
    expect((await asSession(by, `/api/files/${file.id}`)).status).toBe(200);
  });

  it("is not stored when the mark cannot be written", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    const before = [rows(), onDisk()];
    h.db.exec("CREATE TRIGGER test_no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
    try {
      expect((await store(by, shape, { sessionId: into })).status).toBe(500);
    } finally {
      h.db.exec("DROP TRIGGER test_no_marks");
    }
    expect([rows(), onDisk()]).toEqual(before);
  });

  it("is not stored in a chat the session may not push into, or in a folder that is no chat's", async () => {
    const by = await chat([w.opBoard]);
    const before = [rows(), onDisk()];
    const refusals: BoardReply[] = [];
    for (const into of [w.otherChat, NOBODY, "scratch"]) refusals.push(await store(by, shape, { sessionId: into }));
    expect(refusals.map((reply) => [reply.status, reply.body.error])).toEqual(Array(3).fill([404, "session not found"]));
    expect(marksOf(w.otherChat)).toEqual([w.otherBoard]);
    expect([rows(), onDisk()]).toEqual(before);
  });

  it("into its own chat, marks nothing anew", async () => {
    const by = await chat([w.opBoard]);
    const lastAt = (): unknown => h.db.prepare("SELECT last_at FROM session_private_marks WHERE session_id = ?").pluck().get(by);
    const before = lastAt();
    expect(await readers(await stored(by, shape, { sessionId: by }))).toEqual([true, false]);
    expect(lastAt()).toBe(before);
  });
});

describe("a file that cannot be stored under its name", () => {
  it("leaves the chat it was for unmarked", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    expect((await store(by, "json", { sessionId: into, filename: `${"n".repeat(300)}.txt` })).status).toBe(500);
    expect(marksOf(into)).toEqual([]);
  });
});

describe("a scheduler run's session, closed with no board", () => {
  it("keeps what it stores to its person", async () => {
    expect(marksOf(w.opRun)).toEqual([]);
    expect(await readers(await stored(w.opRun, "json"))).toEqual([true, false]);
  });
});

describe("what a session that holds nothing private stores, and what a person uploads", () => {
  it("is as open as it was", async () => {
    const [by, into] = [await chat(), await chat()];
    for (const fields of [{}, { sessionId: into }, { sessionId: "scratch" }] as Array<Record<string, string>>) {
      expect(await readers(await stored(by, "json", fields))).toEqual([true, true]);
    }
    const uploaded = await asOwner(h, w.op, "POST", "/api/files", { filename: "mine.txt", content: "aGk=", sessionId: into });
    expect(uploaded.status).toBe(201);
    expect(await readers(uploaded.body)).toEqual([true, true]);
    expect([marksOf(by), marksOf(into)]).toEqual([[], []]);
  });

  it("stays open when the session reads something private later", async () => {
    const by = await chat();
    const file = await stored(by, "json");
    const { recordMarks } = await import("../../calendar/privacy/marks.js");
    recordMarks(h.db, by, [w.opBoard]);
    expect(await readers(file)).toEqual([true, true]);
  });
});

describe("a person's own agent, whose only mark is its own board", () => {
  let by: string;

  beforeAll(async () => {
    await makePersonalEmployee(h, w.opBoard, "@operator", "own-agent");
    await reloadOrg(h);
    by = await chat([w.opBoard], "own-agent");
  });

  it("hands that mark to no chat it stores into", async () => {
    const into = await chat();
    const file = await stored(by, "json", { sessionId: into });
    expect(marksOf(into)).toEqual([]);
    expect(await readers(file)).toEqual([true, true]);
  });

  it("keeps a file it stores with no chat to its person", async () => {
    expect(await readers(await stored(by, "json"))).toEqual([true, false]);
  });
});

describe("a second copy at a path of the caller's own", () => {
  it("is refused to a session that holds something private, and to no other", async () => {
    const config = h.context.config.gateway as Record<string, unknown>;
    config.allowFileCustomPaths = true;
    try {
      const target = path.join(h.home, "files", "copy.txt");
      const refused = await store(await chat([w.opBoard]), "json", { path: target });
      expect([refused.status, fs.existsSync(target)]).toEqual([400, false]);
      expect((await store(await chat(), "json", { path: target })).status).toBe(201);
    } finally {
      delete config.allowFileCustomPaths;
    }
  });
});
