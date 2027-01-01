import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BoardHarness, BoardReply } from "./board-harness.js";
import { asOwner, seedWorld, startWorld, type Owner, type Seeded } from "./operator-world.js";

/**
 * A stored file is read by whoever may read one of the chats it is in, and is not there for anyone else, on every route
 * that lists, opens, hands on or deletes one. Two owner accounts, each with a chat closed to the other.
 */

let h: BoardHarness;
let w: Seeded;
/** Published in the operator's closed chat; stored in an open chat's folder and given to nobody else; in no chat. */
let closed: Stored;
let open: Stored;
let loose: Stored;

interface Stored { id: string; filename: string; path: string | null }

const NO_FILE = "00000000-0000-4000-8000-000000000000";
const base64 = (text: string): string => Buffer.from(text).toString("base64");
const asSession = async (id: string, method: string, url: string, body?: unknown): Promise<BoardReply> => {
  const identity = await import("../../mcp/identity.js");
  return h.request(method, url, {
    bearer: true,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    },
    ...(body === undefined ? {} : { body }),
  });
};
const publish = async (chat: string, filename: string, text = `words of ${filename}`): Promise<Stored> => {
  const made = await asSession(chat, "POST", `/api/sessions/${chat}/attachments`, { filename, content: base64(text) });
  expect([made.status, made.text]).toEqual([201, expect.stringContaining(filename)]);
  return made.body;
};
const upload = async (who: Owner, filename: string, extra: Record<string, unknown> = {}): Promise<Stored> => {
  const made = await asOwner(h, who, "POST", "/api/files", { filename, content: base64(`words of ${filename}`), ...extra });
  expect([made.status, made.text]).toEqual([201, expect.stringContaining(filename)]);
  return made.body;
};
const send = (who: Owner, chat: string, attachments: string[]): Promise<BoardReply> =>
  asOwner(h, who, "POST", `/api/sessions/${chat}/message`, { message: "look at this", attachments });
const onDisk = (file: Stored): string => file.path ?? path.join(h.home, "files", file.id, file.filename);
const inStore = (file: Stored): string => path.relative(fs.realpathSync(h.home), fs.realpathSync(onDisk(file)));
const listedTo = async (who: Owner): Promise<string[]> => (await asOwner(h, who, "GET", "/api/files")).body.map((file: Stored) => file.id);
const mediaOf = (chat: string): string => (h.db.prepare("SELECT media FROM messages WHERE session_id = ? AND media IS NOT NULL").pluck().all(chat) as string[]).join();
const chat = async (marks: string[] = []): Promise<string> => {
  const { createSession } = await import("../../sessions/registry.js");
  const { recordMarks } = await import("../../calendar/privacy/marks.js");
  const { id } = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never);
  recordMarks(h.db, id, marks);
  return id;
};

/** Every way to ask for one file, with the id and the path of it left out of the answer. */
async function answers(who: Owner, file: Stored, at = inStore(file)): Promise<Record<string, unknown>> {
  const asked = (reply: BoardReply) => [reply.status, reply.text.replaceAll(at, "AT").replaceAll(onDisk(file), "PATH").replaceAll(file.id, "ID")];
  const get = async (url: string) => asked(await asOwner(h, who, "GET", url));
  const abs = encodeURIComponent(path.join(h.home, at));
  return {
    listed: (await listedTo(who)).includes(file.id),
    meta: await get(`/api/files/${file.id}/meta`),
    content: await get(`/api/files/${file.id}`),
    inline: await get(`/api/files/${file.id}?inline=1`),
    head: (await asOwner(h, who, "HEAD", `/api/files/${file.id}`)).status,
    read: await get(`/api/files/read?path=${at}`),
    knowledge: await get(`/api/knowledge/read?path=${at}`),
    probe: await get(`/api/files/probe?path=${at}`),
    linkRead: (await asOwner(h, who, "GET", `/api/sessions/${w.openChat}/files/read?path=${abs}`)).status,
    linkRaw: (await asOwner(h, who, "GET", `/api/sessions/${w.openChat}/files/raw?path=${abs}`)).status,
    linkProbe: Object.values((await asOwner(h, who, "GET", `/api/sessions/${w.openChat}/files/probe?path=${abs}`)).body.reachable),
  };
}

/** The same questions about a file that was never there. */
const missing = (who: Owner): Promise<Record<string, unknown>> =>
  answers(who, { id: NO_FILE, filename: "none.txt", path: path.join(h.home, "none.txt") }, `uploads/2026-01-01/${NO_FILE}/none.txt`);

beforeAll(async () => {
  h = await startWorld();
  w = await seedWorld(h);
  closed = await publish(w.opChat, "closed.txt");
  open = await publish(w.openChat, "open.txt");
  loose = await upload(w.op, "loose.txt");
}, 240_000);
afterAll(async () => { await h.close(); });

describe("a file in a chat that is closed to an owner", () => {
  it("answers them on every route as a file that does not exist", async () => {
    const none = await missing(w.other);
    expect(none).toMatchObject({ listed: false, meta: [404, expect.any(String)], read: [404, expect.any(String)], knowledge: [404, "{\"error\":\"no such instance file: AT\"}"], linkProbe: [false] });
    expect(await answers(w.other, closed)).toEqual(none);
  });

  it("cannot be deleted by them, and is still there", async () => {
    const refused = await asOwner(h, w.other, "DELETE", `/api/files/${closed.id}`);
    const none = await asOwner(h, w.other, "DELETE", `/api/files/${NO_FILE}`);
    expect([refused.status, refused.text]).toEqual([404, none.text]);
    expect(fs.existsSync(onDisk(closed))).toBe(true);
  });

  it("is reached by the owner whose board it is, and by the chat itself", async () => {
    expect(await answers(w.op, closed)).toMatchObject({
      listed: true, meta: [200, expect.any(String)], content: [200, "words of closed.txt"], head: 200, read: [200, expect.stringContaining("words of closed.txt")], knowledge: [200, expect.stringContaining("words of closed.txt")],
      probe: [200, expect.stringContaining("true")], linkRead: 200, linkProbe: [true],
    });
    expect((await asSession(w.opChat, "GET", "/api/files")).body.map((file: Stored) => file.id)).toContain(closed.id);
    for (const url of [`/api/files/${closed.id}`, `/api/files/${closed.id}/meta`, `/api/files/read?path=${inStore(closed)}`, `/api/knowledge/read?path=${inStore(closed)}`]) {
      expect((await asSession(w.opChat, "GET", url)).status, url).toBe(200);
      expect((await asSession(w.openChat, "GET", url)).status, url).toBe(404);
    }
  });

  it("works the other way round", async () => {
    const theirs = await publish(w.otherChat, "theirs.txt");
    expect(await answers(w.op, theirs)).toEqual(await missing(w.op));
    expect(await answers(w.other, theirs)).toMatchObject({ listed: true, head: 200, linkRead: 200 });
  });

  it("holds for a scheduler run's files, which its person alone reads", async () => {
    const ofRun = await publish(w.opRun, "run.txt");
    expect(await answers(w.other, ofRun)).toEqual(await missing(w.other));
    expect((await answers(w.op, ofRun)).head).toBe(200);
  });

  it("says nothing of the chat's folder, or of a name guessed in it", async () => {
    const folder = path.dirname(inStore(closed));
    const none = await asOwner(h, w.other, "GET", `/api/files/read?path=uploads/2026-01-01/${NO_FILE}`);
    for (const at of [folder, `${folder}/guess.txt`]) {
      const reply = await asOwner(h, w.other, "GET", `/api/files/read?path=${at}`);
      expect([reply.status, reply.text], at).toEqual([404, none.text]);
      for (const query of ["", "&offset=-1", "&offset=5"]) {
        const known = await asOwner(h, w.other, "GET", `/api/knowledge/read?path=${at}${query}`);
        expect([known.status, known.body.error], at + query).toEqual([404, `no such instance file: ${at}`]);
      }
    }
  });

  it("is reached by no link to it from a folder they may read", async () => {
    const alias = path.join(path.dirname(onDisk(open)), "alias");
    fs.symlinkSync(path.dirname(onDisk(closed)), alias);
    const at = `${path.dirname(inStore(open))}/alias/closed.txt`;
    expect((await asOwner(h, w.other, "GET", `/api/files/read?path=${at}`)).status).toBe(404);
    expect((await asOwner(h, w.other, "GET", `/api/sessions/${w.openChat}/files/read?path=${at}`)).status).toBe(404);
    expect((await asOwner(h, w.other, "GET", `/api/knowledge/read?path=${at}`)).status).toBe(404);
    expect((await asOwner(h, w.op, "GET", `/api/files/read?path=${at}`)).status).toBe(200);
    fs.unlinkSync(alias);
  });

  it("stays closed when the chat is deleted", async () => {
    const gone = await chat([w.opBoard]);
    const file = await publish(gone, "gone.txt");
    const given = await upload(w.op, "gone-given.txt", { sessionId: w.opRun });
    expect((await send(w.op, gone, [given.id])).status).toBe(200);
    expect((await asOwner(h, w.op, "DELETE", `/api/sessions/${gone}`)).status).toBe(200);
    for (const one of [file, given]) {
      expect(await answers(w.other, one)).toEqual(await missing(w.other));
      expect((await answers(w.op, one)).head).toBe(200);
    }
  });
});

describe("a file given to a second chat", () => {
  it("is closed to whoever may read neither", async () => {
    const second = await chat([w.opBoard]);
    const file = await publish(w.opChat, "twice.txt");
    expect((await send(w.op, second, [file.id])).status).toBe(200);
    expect(mediaOf(second)).toContain(file.id);
    expect(await answers(w.other, file)).toEqual(await missing(w.other));
    expect((await asSession(second, "GET", `/api/files/${file.id}`)).status).toBe(200);
  });

  it.each([["the first", true], ["the second", false]])("is open to whoever may read %s", async (_which, openFirst) => {
    const [first, second] = openFirst ? [w.openChat, w.opChat] : [w.opChat, w.openChat];
    const file = await publish(first, `both-${openFirst}.txt`);
    if (!openFirst) expect((await answers(w.other, file)).head).toBe(404);
    expect((await send(w.op, second, [file.id])).status).toBe(200);
    for (const who of [w.op, w.other]) expect(await answers(who, file)).toMatchObject({ listed: true, head: 200, linkRead: 200, linkProbe: [true] });
  });

  it("is in the chat it was spawned, delegated or copied into", async () => {
    const file = await publish(w.opChat, "handed.txt");
    const inChats = (): string[] => h.db.prepare("SELECT session_id FROM file_chats WHERE file_id = ?").pluck().all(file.id) as string[];
    const spawned = await asOwner(h, w.op, "POST", "/api/sessions", { prompt: "go", employee: "alice", attachments: [file.id] });
    expect([spawned.status, inChats()]).toEqual([201, expect.arrayContaining([spawned.body.id])]);
    const delegated = await asOwner(h, w.op, "POST", "/api/delegations", { task: "go", employee: "alice", attachments: [file.id] });
    expect([delegated.status, inChats()]).toEqual([201, expect.arrayContaining([delegated.body.sessionId])]);
    const { duplicateSession, updateSession } = await import("../../sessions/registry.js");
    const original = await chat();
    const kept = await publish(original, "copied.txt");
    updateSession(original, { engineSessionId: "engine-1" } as never);
    const copy = duplicateSession(original).session.id;
    h.db.prepare("DELETE FROM messages WHERE session_id = ?").run(original);
    expect(h.db.prepare("SELECT session_id FROM file_chats WHERE file_id = ?").pluck().all(kept.id)).toContain(copy);
  });

  it("is in the chat an agent sent it to, though no message shows it", async () => {
    const target = await chat();
    const file = await publish(w.openChat, "agent.txt");
    expect((await asSession(w.openChat, "POST", `/api/sessions/${target}/message`, { message: "here", attachments: [file.id] })).status).toBe(200);
    expect(mediaOf(target)).toBe("");
    expect(h.db.prepare("SELECT session_id FROM file_chats WHERE file_id = ?").pluck().all(file.id)).toContain(target);
  });
});

describe("handing on a file one may not read", () => {
  // Each of these has a file of its own: one already deleted by a broken rule would answer as unknown and prove nothing.
  let theirs: Stored;
  let made = 0;
  beforeEach(async () => { theirs = await publish(w.opChat, `handed-on-${++made}.txt`); });

  it("does nothing by message or spawn, as for an id that names no file", async () => {
    const mine = await chat();
    expect((await send(w.other, mine, [theirs.id])).status).toBe(200);
    const spawned = await asOwner(h, w.other, "POST", "/api/sessions", { prompt: "go", employee: "alice", attachments: [theirs.id] });
    expect(spawned.status).toBe(201);
    expect(mediaOf(mine) + mediaOf(spawned.body.id)).toBe("");
    expect((await answers(w.other, theirs)).head).toBe(404);
  });

  it("is refused by delegation with the answer an unknown id gets", async () => {
    const ask = async (id: string) => {
      const reply = await asOwner(h, w.other, "POST", "/api/delegations", { task: "go", employee: "alice", attachments: [id] });
      return [reply.status, reply.text.replaceAll(id, "ID")];
    };
    expect(await ask(theirs.id)).toEqual(await ask(NO_FILE));
    expect((await ask(open.id))[0]).toBe(201);
  });

  it("is refused by path, into a chat and onto a Todo", async () => {
    for (const url of [`/api/sessions/${w.openChat}/attachments`, `/api/work-items/${w.sharedTodo}/attachments`]) {
      const ask = async (at: string) => {
        const reply = await asOwner(h, w.other, "POST", url, { path: at });
        return [reply.status, reply.text.replaceAll(at, "AT")];
      };
      expect(await ask(onDisk(theirs)), url).toEqual(await ask(path.join(path.dirname(onDisk(open)), "none.txt")));
      expect((await ask(onDisk(open)))[0], url).toBe(201);
    }
  });
});

describe("a file in no closed chat", () => {
  it("is every owner's, as it was", async () => {
    for (const file of [open, loose]) for (const who of [w.op, w.other]) expect((await answers(who, file)).head, file.filename).toBe(200);
    expect(await listedTo(w.other)).toEqual(expect.arrayContaining([open.id, loose.id]));
    expect((await asOwner(h, w.other, "DELETE", `/api/files/${loose.id}`)).status).toBe(200);
    expect(h.db.prepare("SELECT COUNT(*) FROM files WHERE id = ?").pluck().get(loose.id)).toBe(0);
  });

  it("is kept by no shared cache, since who may read it can change", async () => {
    expect((await asOwner(h, w.op, "GET", `/api/files/${open.id}`)).header("cache-control")).toMatch(/^private,/);
  });
});

describe("an agent on the board, in a chat that has read nothing private", () => {
  const marks = (id: string): string[] => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(id) as string[];
  let made = 0;
  let file: Stored;

  beforeAll(() => {
    h.db.prepare("INSERT OR IGNORE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, 'alice', '@operator', '2026-01-01')").run(w.opBoard);
  });
  afterAll(() => { h.db.prepare("DELETE FROM board_employee_grants WHERE department = ?").run(w.opBoard); });
  beforeEach(async () => { file = await publish(w.opChat, `by-an-agent-${++made}.txt`); });

  it("is not marked by a list, nor by a file that is open elsewhere", async () => {
    const reader = await chat();
    expect((await send(w.op, await chat(), [file.id])).status).toBe(200);
    expect((await asSession(reader, "GET", "/api/files")).text).not.toContain(closed.id);
    for (const url of [`/api/files/${file.id}`, `/api/files/read?path=${inStore(file)}`]) expect((await asSession(reader, "GET", url)).status, url).toBe(200);
    expect(marks(reader)).toEqual([]);
  });

  it.each<[string, (at: string) => string, string?]>([
    ["content", () => `/api/files/${file.id}`], ["headers", () => `/api/files/${file.id}`, "HEAD"], ["description", () => `/api/files/${file.id}/meta`],
    ["path", (at) => `/api/files/read?path=${at}`], ["knowledge reader", (at) => `/api/knowledge/read?path=${at}`],
    ["knowledge reader, padded", (at) => `/api/knowledge/read?path=%20${at}%20`],
  ])("is marked as if it had read the chat, by its %s", async (_what, url, method = "GET") => {
    const reader = await chat();
    expect((await asSession(reader, method, url(inStore(file)))).status).toBe(200);
    expect(marks(reader)).toEqual([w.opBoard]);
  });

  it.each(["files", "knowledge"])("is marked when the %s reader gets there through a link in an open chat's folder", async (reads) => {
    const alias = path.join(path.dirname(onDisk(open)), `to-${reads}`);
    fs.symlinkSync(path.dirname(onDisk(file)), alias);
    try {
      const reader = await chat();
      const at = `${path.dirname(inStore(open))}/to-${reads}/${file.filename}`;
      expect((await asSession(reader, "GET", `/api/${reads}/read?path=${at}`)).status).toBe(200);
      expect(marks(reader)).toEqual([w.opBoard]);
    } finally {
      fs.unlinkSync(alias);
    }
  });

  const delegate = (sender: string, extra: Record<string, unknown> = {}) => asSession(sender, "POST", "/api/delegations", { task: "go", employee: "alice", attachments: [file.id], ...extra });
  const ways: Array<[string, (sender: string) => Promise<string>]> = [
    ["a message", async (sender) => {
      const to = await chat();
      expect((await asSession(sender, "POST", `/api/sessions/${to}/message`, { message: "here", attachments: [file.id] })).status).toBe(200);
      return to;
    }],
    ["a spawn", async (sender) => (await asSession(sender, "POST", "/api/sessions", { prompt: "go", employee: "alice", attachments: [file.id] })).body.id],
    ["a delegation", async (sender) => (await delegate(sender)).body.sessionId],
    ["a delegation into a live chat", async (sender) => {
      const first = await asSession(sender, "POST", "/api/delegations", { task: "go", employee: "alice" });
      expect([first.status, marks(first.body.sessionId)]).toEqual([201, []]);
      const second = await delegate(sender, { workItemId: first.body.workItemId });
      expect([second.status, second.body.sessionId]).toEqual([expect.any(Number), first.body.sessionId]);
      return second.body.sessionId;
    }],
  ];
  it.each(ways)("gives the file away by %s and both chats are closed with it", async (_way, give) => {
    const sender = await chat();
    const to = await give(sender);
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE id = ?").pluck().get(to)).toBe(1);
    expect([marks(sender), marks(to)]).toEqual([[w.opBoard], [w.opBoard]]);
    expect(await answers(w.other, file)).toEqual(await missing(w.other));
    expect((await asOwner(h, w.other, "GET", `/api/sessions/${to}`)).status).toBe(404);
    expect((await asOwner(h, w.op, "GET", `/api/sessions/${to}`)).status).toBe(200);
  });

  /** A scheduler run's chat of the operator's: closed by whose it is, with or without a board. */
  async function runChat(boards: string[] = []): Promise<string> {
    const id = await chat(boards);
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, '@operator', 'manual', 'applied', 'f', '2026-01-01', ?)").run(`run_${id}`, id);
    return id;
  }

  it("is marked by a file that is also in a scheduler run, which is no open chat for carrying no board", async () => {
    const ofRun = await publish(await runChat(), `of-a-run-${made}.txt`);
    expect((await send(w.op, w.opChat, [ofRun.id])).status).toBe(200);
    for (const url of [`/api/files/${ofRun.id}`, `/api/knowledge/read?path=${inStore(ofRun)}`]) {
      const reader = await chat();
      expect([(await asSession(reader, "GET", url)).status, marks(reader)], url).toEqual([200, [w.opBoard]]);
    }
    const [sender, to] = [await chat(), await chat()];
    expect((await asSession(sender, "POST", `/api/sessions/${to}/message`, { message: "here", attachments: [ofRun.id] })).status).toBe(200);
    expect([marks(sender), marks(to)]).toEqual([[w.opBoard], [w.opBoard]]);
    expect(await answers(w.other, ofRun)).toEqual(await missing(w.other));
  });

  it("carries the boards of a run it is in, and none of a run without one", async () => {
    const { chatsBehindFile } = await import("../../calendar/privacy/file-access.js");
    const behind = (of: Stored) => {
      const url = new URL(`http://localhost/api/files/${of.id}`);
      return [...new Set(chatsBehindFile({ method: "GET", pathname: url.pathname, url } as never))];
    };
    const [marked, plain] = [await runChat([w.opBoard]), await runChat()];
    expect(behind(await publish(marked, `of-a-marked-run-${made}.txt`))).toEqual([marked]);
    expect(behind(await publish(plain, `of-a-plain-run-${made}.txt`))).toEqual([]);
  });

  it("marks nobody by giving away a file that is open", async () => {
    const [sender, to] = [await chat(), await chat()];
    expect((await asSession(sender, "POST", `/api/sessions/${to}/message`, { message: "here", attachments: [open.id] })).status).toBe(200);
    expect([marks(sender), marks(to)]).toEqual([[], []]);
  });
});

describe("a calling chat that may not read the chat a file is in", () => {
  const started = async (who: Owner): Promise<string> => {
    const made = await asOwner(h, who, "POST", "/api/sessions", { prompt: "go", employee: "alice" });
    expect([made.status, made.text]).toEqual([201, expect.any(String)]);
    return made.body.id;
  };

  /** A job's run, driven as the schedule drives it. */
  async function cronChat(): Promise<string> {
    const { SessionManager } = await import("../../sessions/manager.js");
    const { runCronJob } = await import("../../cron/runner.js");
    const { NOBODY_BEHIND, NOTE_NOBODY } = await import("../../calendar/privacy/session-people.js");
    const engine = { name: "claude", run: async () => ({ sessionId: "e1", result: "done" }), isAlive: () => false, kill: () => {}, killAll: () => {} };
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as never;
    const job = { id: "reads-files", name: "Reads files", enabled: true, schedule: "0 9 * * *", employee: "alice", prompt: "go" };
    await runCronJob(job as never, new SessionManager(config, new Map([["claude", engine as never]]), "boot"), config, new Map(), { trigger: "schedule", behind: NOBODY_BEHIND, noteBehind: NOTE_NOBODY });
    return h.db.prepare("SELECT id FROM sessions WHERE source = 'cron'").pluck().get() as string;
  }

  /** A side session, spawned with what `ctx.sessions.start` passes (apps/side-sessions.ts). */
  async function appChat(): Promise<string> {
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const { UNKNOWN_BEHIND } = await import("../../calendar/privacy/session-people.js");
    const made = await spawnSession(h.context, { prompt: "go", employee: "alice", provenance: { source: "app", sourceRef: "pot", sessionKey: "app:pot" }, behind: UNKNOWN_BEHIND } as never);
    if (!made.ok) throw new Error(made.error);
    return made.session.id;
  }

  /** The operator's own chat, which could read the file, until the other owner writes in it. */
  async function writtenInChat(): Promise<string> {
    const id = await started(w.op);
    expect((await asOwner(h, w.other, "POST", `/api/sessions/${id}/message`, { message: "and this" })).status).toBe(200);
    return id;
  }

  const answersTo = async (caller: string, file: Stored, at = inStore(file)): Promise<unknown[]> => {
    const ask = async (method: string, url: string, body?: unknown) => {
      const reply = await asSession(caller, method, url, body);
      return [reply.status, reply.text.replaceAll(at, "AT").replaceAll(file.id, "ID")];
    };
    return [
      (await asSession(caller, "GET", "/api/files")).body.some((one: Stored) => one.id === file.id),
      await ask("GET", `/api/files/${file.id}/meta`), await ask("GET", `/api/files/${file.id}`), await ask("GET", `/api/files/read?path=${at}`),
      await ask("GET", `/api/knowledge/read?path=${at}`), await ask("GET", `/api/files/probe?path=${at}`), await ask("DELETE", `/api/files/${file.id}`),
      await ask("POST", "/api/delegations", { task: "go", employee: "alice", attachments: [file.id] }),
    ];
  };

  it("control: the operator's own chat, with nobody else in it, may read it", async () => {
    const mine = await started(w.op);
    expect((await asSession(mine, "GET", `/api/files/${closed.id}`)).text).toBe("words of closed.txt");
  });

  it.each([
    ["another owner's chat", () => started(w.other)],
    ["a chat somebody else has written in", writtenInChat],
    ["a cron job's chat", cronChat],
    ["a chat started by a custom app", appChat],
  ])("is told the file does not exist: %s", async (_kind, make) => {
    const caller = await make();
    const file = await publish(w.opChat, `asked-${Math.random()}.txt`);
    const none = { id: NO_FILE, filename: "none.txt", path: path.join(h.home, "none.txt") };
    const unknown = await answersTo(caller, none, `uploads/2026-01-01/${NO_FILE}/none.txt`);
    expect(unknown.map((one) => (Array.isArray(one) ? one[0] : one))).toEqual([false, 404, 404, 404, 404, 403, 403, 400]);
    expect(await answersTo(caller, file)).toEqual(unknown);
    expect((await asSession(caller, "GET", `/api/files/${open.id}`)).status).toBe(200);

    const target = await chat();
    expect((await asSession(caller, "POST", `/api/sessions/${target}/message`, { message: "here", attachments: [file.id] })).status).toBe(200);
    const spawned = await asSession(caller, "POST", "/api/sessions", { prompt: "go", employee: "alice", attachments: [file.id] });
    expect(spawned.status).toBe(201);
    expect(h.db.prepare("SELECT session_id FROM file_chats WHERE file_id = ? AND session_id IN (?, ?)").all(file.id, target, spawned.body.id)).toEqual([]);
    expect(h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").all(caller)).toEqual([]);
  });
});
