import fs from "node:fs";
import * as Y from "yjs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { expect } from "vitest";
import WebSocket from "ws";
import { HANDED, handOn, type Handed } from "./access-hand-ons.js";

/**
 * The world the access test asks about (specs/025-notes-canvas, SC-009, T070): a real gateway on its own port with its
 * own temporary home, the operator's notes, the chats that have read one or been handed it by one that had, and every
 * kind of person and chat there is to ask. Who may read which note is what `access.ts` answers.
 *
 * HUNDREDFOLD_HOME is set as this module is evaluated, so the test imports it before anything that reads the home.
 */

export const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-access-"));
process.env.HUNDREDFOLD_HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, "claude-config");

/** In every planted text, so that a search can ask for it. Sent in requests, so seeing it back says nothing. */
export const FIND = "zqfindme";

/**
 * The words that appear nowhere else, by where each was put. Whoever may not read the note must never be given one, and
 * nothing here is ever sent in a request by them.
 */
export const WORDS: Readonly<Record<string, string>> = {
  noteTitle: "zqnotetitle", noteBody: "zqnotebody", noteFile: "zqnotefile", noteFileName: "zqnotefilename",
  prompt: "zqfirstprompt", reply: "zqreply", message: "zqqueued", sent: "zqsent", spawn: "zqspawned", delegation: "zqdelegated",
  fileName: "zqfilename", fileBody: "zqfilebody", givenName: "zqgivenname", givenBody: "zqgivenbody", heartbeat: "zqheartbeat", later: "zqlater", question: "zqquestion",
  compaction: "zqcompaction", runLog: "zqrunlog", toolInput: "zqtoolinput", toolOutput: "zqtooloutput",
  transcript: "zqtranscript", memberChat: "zqmemberchat", sharedMemberChat: "zqsharedmember", purged: "zqpurged",
  titleRead: "zqtitleread", titleSent: "zqtitlesent", titleSpawned: "zqtitlespawned", titleDelegated: "zqtitledelegated",
  titleCopy: "zqtitlecopy", titleMember: "zqtitlemember", titleSharedMember: "zqtitleshared", titlePurged: "zqtitlepurged",
  memberKept: "zqmemberkept",
  openTitle: "zqopennotetitle", openBody: "zqopennotebody", openRead: "zqopenread", titleOpenRead: "zqtitleopen",
  sealedTitle: "zqsealednotetitle", sealedBody: "zqsealednotebody", sealedRead: "zqsealedread", titleSealedRead: "zqtitlesealed",
  waiting: "zqwaiting", below: "zqbelow", titleBelow: "zqtitlebelow",
  ...Object.fromEntries(HANDED.flatMap((name) => [[name, `zqheld${name.toLowerCase()}`], [`title ${name}`, `zqnamed${name.toLowerCase()}`]])),
};

/**
 * The notes: the private one, one deleted for good, one open to the company's agents, and one opened to a closed
 * department's agents as well.
 */
export const NOTES = ["private", "purged", "open", "sealed"] as const;
export type NoteName = (typeof NOTES)[number];

/** The words that are each note's, or a chat's that has read it: every other is the private one's. */
const WORDS_OF: Readonly<Record<Exclude<NoteName, "private">, readonly string[]>> = {
  purged: [WORDS.purged!, WORDS.titlePurged!],
  open: [WORDS.openTitle!, WORDS.openBody!, WORDS.openRead!, WORDS.titleOpenRead!],
  sealed: [WORDS.sealedTitle!, WORDS.sealedBody!, WORDS.sealedRead!, WORDS.titleSealedRead!],
};
const PRIVATE_WORDS = Object.values(WORDS).filter((word) => !Object.values(WORDS_OF).flat().includes(word));

/** The chats that hold a note's words: the one that read it, and those it handed them to. */
export const MARKED = [
  "read", "sent", "spawned", "delegated", "copy", "memberChat", "sharedMemberChat", "memberKept", "purged", "openRead", "sealedRead", "setter", "below",
  ...HANDED,
] as const;
export type MarkedChat = (typeof MARKED)[number];

/**
 * Whose note's words each chat was given. What is kept from a reader goes by this, never by the marks the gateway records:
 * a mark it misses would otherwise take its chat off what is checked.
 */
const HOLDS = (name: MarkedChat): NoteName => (name === "purged" ? "purged" : name === "openRead" ? "open" : name === "sealedRead" ? "sealed" : "private");

/** What is kept from one reader: the words, the chats and notes by name, and every id that names one of them. */
export interface Hidden { words: ReadonlySet<string>; chats: ReadonlySet<string>; ids: ReadonlySet<string> }

export interface Reply { status: number; text: string; headers: Record<string, string> }

export interface Reader {
  name: string;
  /** Whether FR-031 and FR-033 let them read the private note, with the operator's account confirmed. */
  may: boolean;
  /** Which of the two open notes they may read, where that is not both for one who may read the private one and none for one who may not. */
  opens?: ReadonlyArray<"open" | "sealed">;
  /** A signed-in person's account. */
  account?: string;
  /** The gateway's own token. */
  token?: boolean;
  /** What a request of theirs carries. */
  headers: Record<string, string>;
  /** A chat's id, for a reader that is one. */
  sessionId?: string;
  /** In the normal run: the readers most likely to be let in by mistake, and those the test needs to prove it sees. */
  core?: boolean;
}

export interface World {
  base: string;
  port: number;
  db: import("better-sqlite3").Database;
  /** The gateway's own token, which a tool server is given. */
  token: string;
  people: Reader[];
  chats: Reader[];
  marked: Record<MarkedChat, string>;
  /** Chats that hold no note's words and show something of one that does: what waits to be sent to them, or their child. */
  through: readonly string[];
  notes: Record<NoteName, string>;
  /** Whether `access.ts` lets this reader be given what carries the note, asked now. */
  mayRead(reader: Reader, note: NoteName): boolean;
  /** What `access.ts` keeps from this reader, worked out once: for every reader when the world has been planted. */
  hiddenFrom(reader: Reader): Hidden;
  /** What else a path can name: each stands in one of its segments. */
  /** The account of the other owner, who is not on the note. */
  otherOwner: string;
  /** The account of the note's owner. */
  noteOwner: string;
  /** The marked chats that any owner may stop, though they may not read them: a board member's own, and a scheduler run's. */
  stoppedByAnyOwner: readonly string[];
  /** Whether this chat's queue is paused. */
  paused(sessionId: string): boolean;
  ids: {
    /** The account of the board member the note is shared with. */
    sharedMember: string;
    todo: string; delegationTodo: string; heartbeat: string; scheduled: string; decision: string; cron: string;
    queueItem: string; note: string; noteFile: string; message: string; hookRun: string; delivery: string; member: string; filePath: string; file: string; givenFile: string; givenPath: string;
    /** A Todo of the closed department that such a child works, and a file the child attached. */
    belowTodo: string; belowFile: string;
  };
  /** A request of the gateway with whatever headers say who is asking. */
  ask(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<Reply>;
  agent(sessionId: string): Record<string, string>;
  /** Everything heard on each person's live socket since it was opened. */
  heard: Map<string, string[]>;
  settle(): Promise<void>;
  /** Waits for every turn that is running to end. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/** What a stream opens with: it is read that far and left, and nothing it sends later is searched. */
async function opening(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const first = await Promise.race([reader.read(), new Promise<undefined>((resolve) => setTimeout(resolve, 250))]);
  await reader.cancel();
  return first?.value ? new TextDecoder().decode(first.value) : "";
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

const PASSWORD = "correct horse battery staple";

function writeHome(port: number): void {
  const org = path.join(home, "org", "ops");
  fs.mkdirSync(org, { recursive: true });
  for (const name of ["alice", "bob"]) {
    fs.writeFileSync(path.join(org, `${name}.yaml`),
      `name: ${name}\ndisplayName: ${name}\ndepartment: ops\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test agent\n`);
  }
  // A closed department and its one agent (FR-011).
  const sealed = path.join(home, "org", "sealed");
  fs.mkdirSync(sealed, { recursive: true });
  fs.writeFileSync(path.join(sealed, "department.yaml"), "name: sealed\nscope: scoped\n");
  fs.writeFileSync(path.join(sealed, "sealer.yaml"), "name: sealer\ndisplayName: sealer\ndepartment: sealed\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n");
  // A board member's own agent runs on Claude Code alone, and only one that says its version: this says one and does nothing.
  const claude = path.join(home, "claude-stand-in");
  fs.writeFileSync(claude, '#!/bin/sh\n[ "$1" = "--version" ] && echo "2.1.0 (Claude Code)"\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, "config.yaml"), yaml.dump({
    // Sign-in is on, as it is by default: without it everybody on the machine is the operator.
    gateway: {
      port, host: "127.0.0.1",
      // A Todo left quiet has its chat asked to carry on after a quarter of an hour, which the long run outlasts and would
      // take for a change a write had made.
      todoQuietWatch: { enabled: false },
      // So that the two files a phone reads, and the remote connector's door, answer something.
      appLinks: { ios: ["ABCDE12345.example.app"], android: [{ package: "example.app", sha256: [Array(32).fill("AA").join(":")] }] },
      remoteMcp: {
        enabled: true, resourceUrl: "https://example.test/mcp", allowedEmails: ["olive@example.test"],
        access: { teamDomain: "example.cloudflareaccess.com", aud: "neutral" },
      },
    },
    // The engines are the test run's stand-ins, which do nothing.
    // Every other engine is pointed nowhere, so that the machine's own is never run.
    engines: {
      default: "codex", codex: { bin: "codex", model: "gpt-5.6-sol" }, claude: { bin: claude, model: "sonnet" },
      ...Object.fromEntries(["antigravity", "grok", "hermes", "pi", "opencode", "musecode"].map((engine) => [engine, { bin: path.join(home, "no-such-engine"), model: "none" }])),
    },
    portal: { portalName: "Note access", setupComplete: true }, connectors: {}, mcp: {}, sessions: {}, voice: { enabled: true },
    calendar: { enabled: true, timeZone: "Europe/London" }, // At the level that writes the most, since the log is searched for the words.
    // So that its routes are asked as the others are. Nothing answers at the backend: a recall is a word search alone.
    memory: { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } },
    logging: { level: "debug", stdout: false, file: true },
  }));
}

export async function buildWorld(): Promise<World> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  writeHome(port);

  // A paused queue is kept in memory alone, so the gateway's own queue is taken hold of as it is first paused.
  const { SessionQueue } = await import("../../../sessions/queue.js");
  let queue: InstanceType<typeof SessionQueue> | undefined;
  const pauseQueue = SessionQueue.prototype.pauseQueue;
  SessionQueue.prototype.pauseQueue = function (this: InstanceType<typeof SessionQueue>, key: string) {
    queue = this;
    pauseQueue.call(this, key);
  };
  const { startGateway } = await import("../../../gateway/server.js");
  const { loadConfig } = await import("../../../shared/config.js");
  const cleanup = await startGateway(loadConfig());

  const db = (await import("../../../shared/db.js")).initDb();
  const registry = await import("../../../sessions/registry.js");
  const identity = await import("../../../mcp/identity.js");
  const token = (await import("../../../gateway/auth.js")).readGatewayAuthToken(home)!;

  const ask: World["ask"] = async (method, url, headers, body) => {
    const res = await fetch(`${base}${url}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(10_000),
      headers: { origin: base, ...headers, ...(body === undefined || body instanceof FormData ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
    const text = res.headers.get("content-type")?.includes("text/event-stream") ? await opening(res) : await res.text();
    return { status: res.status, text, headers: Object.fromEntries(res.headers) };
  };
  /** A step of the set-up, which has to work. */
  const done = async (method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<any> => {
    const reply = await ask(method, url, headers, body);
    if (reply.status >= 300) throw new Error(`set-up: ${method} ${url} answered ${reply.status}: ${reply.text.slice(0, 300)}`);
    return reply.text ? JSON.parse(reply.text) : null;
  };

  const operator = { authorization: `Bearer ${token}` };
  const agent: World["agent"] = (sessionId) => ({
    ...operator,
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
  });

  // ── People ────────────────────────────────────────────────────────────────
  const cookieOf = async (reply: Response): Promise<string> => reply.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const accept = async (url: string, body: unknown, email: string): Promise<{ cookie: string; id: string }> => {
    const invite = await done("POST", url, operator, body);
    const res = await fetch(`${base}/api/auth/invites/accept`, {
      method: "POST", headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ token: invite.link.split("#")[1], displayName: email.split("@")[0], password: PASSWORD }),
    });
    if (res.status !== 200) throw new Error(`set-up: ${email} not let in: ${res.status}`);
    return { cookie: await cookieOf(res), id: db.prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string };
  };
  const owner = (email: string) => accept("/api/people/invites", { email, instanceRole: "owner" }, email);
  const olive = await owner("olive@example.test");
  await done("PATCH", "/api/calendar/operator-account", { cookie: olive.cookie }, { accountId: olive.id, confirm: true });
  const sam = await owner("sam@example.test");
  const pat = await owner("pat@example.test");
  const dee = await owner("dee@example.test");
  const { ensureDepartmentRegistered } = await import("../../../work-items/store.js");
  ensureDepartmentRegistered("ops");
  const member = (email: string) => accept("/api/boards/ops/invites", { email, role: "collaborator" }, email);
  // Two board members: the note is shared with one. Each has a chat of their own agent that read it.
  const cleo = await member("cleo@example.test");
  const mina = await member("mina@example.test");
  // A member's personal board is made the first time they ask for their boards, which would tell two answers apart.
  for (const who of [cleo, mina]) await done("GET", "/api/member/boards/personal", { cookie: who.cookie });

  // ── The note ──────────────────────────────────────────────────────────────
  const { makeNote, markNote } = await import("../../../calendar/__tests__/note-marks-fixture.js");
  const note = makeNote(db, { owner: "@operator", title: `${WORDS.noteTitle} ${FIND}`, sharedWith: [`user:${pat.id}`, `user:${dee.id}`, `user:${mina.id}`] });
  const num = db.prepare("SELECT num FROM human_notes WHERE id = ?").pluck().get(note) as number;
  db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(num, `${WORDS.noteTitle} ${FIND}`, `${WORDS.noteBody} ${FIND}`);
  // A real document, so that what opens the note finds the words in it.
  const { writeNote } = await import("../markdown/index.js");
  const document = new Y.Doc();
  writeNote(document, { title: `${WORDS.noteTitle} ${FIND}`, markdown: `${WORDS.noteBody} ${FIND}` }, { fileAddress: (source) => source });
  db.prepare("INSERT INTO human_note_docs (note_id, state) VALUES (?, ?)").run(note, Buffer.from(Y.encodeStateAsUpdate(document)));
  // A version that can be drawn, so that the route that reads one has words to give.
  const { compress } = await import("../helper-history.js");
  db.prepare("INSERT INTO human_note_versions (id, note_id, at, state) VALUES ('ver_1', ?, ?, ?)").run(note, new Date().toISOString(), Buffer.from(compress(Y.encodeStateAsUpdate(document))));
  // A file the note is stored with, whose words are in its bytes and in its name.
  const { storeNoteFile, recordNoteFiles } = await import("../files.js");
  const noteFile = storeNoteFile(db, home, {
    noteId: note, bytes: Buffer.from(`${WORDS.noteFile} ${FIND}`), name: `${WORDS.noteFileName}.txt`, person: "@operator",
  })!.source;
  recordNoteFiles(db, note, [noteFile]);
  const purged = makeNote(db, { owner: "@operator", title: "purged", purged: true });

  // ── The chats that hold its words ─────────────────────────────────────────
  const asOlive = { cookie: olive.cookie };
  const startChat = async (who: Record<string, string>, employee: string, prompt: string): Promise<string> =>
    (await done("POST", "/api/sessions", who, { prompt, employee })).id;
  const idle = async (): Promise<void> => {
    for (let tries = 0; tries < 200; tries++) {
      if (!db.prepare("SELECT 1 FROM sessions WHERE status = 'running' LIMIT 1").get()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  // Made and marked before anybody listens: until a chat has read the note, its title is anybody's to hear.
  const read = await startChat(asOlive, "alice", "hello");
  const sent = await startChat(asOlive, "bob", "hello");
  await idle();
  const rename = (id: string, title: string) => done("PUT", `/api/sessions/${id}`, asOlive, { title: `${title} ${FIND}` });
  const pause = (id: string) => done("POST", `/api/sessions/${id}/queue/pause`, asOlive, {});
  await pause(read);
  await pause(sent);
  markNote(db, read, note);
  await rename(read, WORDS.titleRead);
  db.prepare(`INSERT INTO human_note_changes (id, note_id, by, session_id, kind, started_at, ended_at, blocks, shown)
    VALUES ('chg_1', ?, 'alice', ?, 'edit', ?, ?, '[]', 1)`).run(note, read, new Date().toISOString(), new Date().toISOString());
  // Claude, whose conversations are the ones a chat can compact.
  db.prepare("UPDATE sessions SET engine = 'claude', model = 'sonnet' WHERE id = ?").run(read);
  registry.recordEngineSessionId(read, "claude", "11111111-2222-4333-8444-555555555555");

  // A board member's chat with their own agent that read the note: one the note is shared with, and one it is not.
  const { createSession } = registry;
  const memberPerson = (who: { id: string }): string => `user:${who.id}`;
  const memberChatOf = (who: { id: string }, name: string, title: string, words: string): string => {
    const person = memberPerson(who);
    const id = createSession({
      engine: "claude", source: "web", sourceRef: `web:${name}`, sessionKey: `web:${name}`, employee: name, title: `${title} ${FIND}`,
      held: { person, toolset: "held-chat", tools: ["held_check"] }, people: [person], noteBehind: [person] as never,
    } as never).id;
    markNote(db, id, note);
    registry.insertMessage(id, "assistant", `${words} ${FIND}`);
    return id;
  };
  const memberChat = memberChatOf(cleo, "cleos-helper", WORDS.titleMember, WORDS.memberChat);
  const sharedMemberChat = memberChatOf(mina, "minas-helper", WORDS.titleSharedMember, WORDS.sharedMemberChat);
  const gone = createSession({ engine: "codex", source: "web", sourceRef: "web:purged", sessionKey: "web:purged", title: `${WORDS.titlePurged} ${FIND}`, noteBehind: ["@operator"] as never } as never).id;
  markNote(db, gone, purged);
  registry.insertMessage(gone, "assistant", `${WORDS.purged} ${FIND}`);
  // The two open notes, each read by a chat of the owner's.
  const openNote = (title: string, body: string, departments: readonly string[]): string => {
    const id = makeNote(db, { owner: "@operator", title: `${title} ${FIND}` });
    db.prepare("UPDATE human_notes SET open_to_company = 1 WHERE id = ?").run(id);
    for (const department of departments) db.prepare("INSERT INTO human_note_departments (note_id, department) VALUES (?, ?)").run(id, department);
    const row = db.prepare("SELECT num FROM human_notes WHERE id = ?").pluck().get(id) as number;
    db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(row, `${title} ${FIND}`, `${body} ${FIND}`);
    db.prepare("INSERT INTO human_note_docs (note_id, state) VALUES (?, ?)").run(id, Buffer.from(`${body} ${FIND}`));
    return id;
  };
  const open = openNote(WORDS.openTitle!, WORDS.openBody!, []);
  const openSealed = openNote(WORDS.sealedTitle!, WORDS.sealedBody!, ["sealed"]);
  const readerOf = async (employee: string, opened: string, words: string, title: string): Promise<string> => {
    const id = await startChat(asOlive, employee, "neutral words");
    await idle();
    markNote(db, id, opened);
    registry.insertMessage(id, "assistant", `${words} ${FIND}`);
    await rename(id, title);
    return id;
  };
  const openRead = await readerOf("alice", open, WORDS.openRead!, WORDS.titleOpenRead!);
  // The closed department's own, as its chats reach no other department's.
  const sealedRead = await readerOf("sealer", openSealed, WORDS.sealedRead!, WORDS.titleSealedRead!);
  // Every other way a mark is handed on, done before anybody listens, as until then each chat is anybody's to hear of.
  const handed = await handOn({
    ask, done, agent, db, owner: asOlive, member: mina, note, read, startChat, idle,
    async markedChat() {
      const id = await startChat(asOlive, "alice", "neutral words");
      await idle();
      markNote(db, id, note);
      return id;
    },
  });
  for (const name of HANDED) {
    registry.insertMessage(handed[name as Handed], "assistant", `${WORDS[name]} ${FIND}`);
    registry.updateSession(handed[name as Handed], { title: `${WORDS[`title ${name}`]} ${FIND}` });
  }
  // The later run's own words are what its record says it did, which readers of the calendar are answered.
  db.prepare("UPDATE calendar_runs SET summary = ? WHERE id = 'run_3'").run(`${WORDS.runTold} ${FIND}`);

  // ── Chats that show something of one that holds the words, and hold none ──
  // A message set for later by a chat that read the note only after setting it: the chat it waits for was handed nothing.
  const waitingIn = await startChat(asOlive, "alice", "neutral words");
  const setter = await startChat(asOlive, "alice", "neutral words");
  await idle();
  await done("POST", `/api/sessions/${waitingIn}/scheduled-messages`, agent(setter), {
    message: `${WORDS.waiting} ${FIND}`, sendAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  markNote(db, setter, note);
  // A chat and a child of it that has read the note, for the lists that name a child by what it works on: on a Todo of
  // the department, with a file, and stopped because its login was refused.
  const above = await startChat(asOlive, "sealer", "neutral words");
  await idle();
  const below = createSession({
    engine: "claude", source: "web", sourceRef: "web:below", sessionKey: "web:below", employee: "sealer", parentSessionId: above,
    title: `${WORDS.titleBelow} ${FIND}`, people: ["@operator"], noteBehind: ["@operator"] as never,
  } as never).id;
  const belowFile = (await done("POST", `/api/sessions/${below}/attachments`, agent(below), {
    content: Buffer.from("neutral").toString("base64"), filename: "neutral-below.txt",
  })).id as string;
  markNote(db, below, note);
  registry.insertMessage(below, "assistant", `${WORDS.below} ${FIND}`);
  ensureDepartmentRegistered("sealed");
  const belowTodo = (await done("POST", "/api/work-items", asOlive, { title: "Neutral sealed task", department: "sealed" })).workItem.id as string;
  // Its turn ended, after its parent last did anything: the parent lists it among what it waits on, and a refused login
  // among what it stopped.
  db.prepare("UPDATE sessions SET work_item_id = ?, last_activity = ?, attempt_token = 'neutral', attempt_outcome = 'failed' WHERE id = ?")
    .run(belowTodo, new Date(Date.now() + 60_000).toISOString(), below);
  const { sessionLoginKey } = await import("../../../sessions/login-stops.js");
  const { orgRegistry } = await import("../../../gateway/org-registry.js");
  const loginKey = sessionLoginKey(registry.getSession(below)!, orgRegistry(loadConfig()).get("sealer"), loadConfig());
  db.prepare(`INSERT INTO login_stops (session_id, login_key, attempt_token, queue_item_id, prompt, attachments, operator_turn, stopped_at)
    VALUES (?, ?, 'neutral', NULL, 'neutral words', '[]', 0, ?)`).run(below, loginKey, new Date().toISOString());

  // A board member who is not on the note, with an agent of their own that is there: a chat with it that has read the
  // note is theirs, and still not one their other chats may be given.
  await done("PUT", `/api/people/${cleo.id}/employee-allowance`, asOlive, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] });
  const errand = (await done("POST", "/api/member/employees", { cookie: cleo.cookie }, {
    displayName: "Aide", persona: "Helps.", engine: "claude", model: "sonnet",
  })).employee.name as string;
  const memberKept = memberChatOf(cleo, errand, "kept", WORDS.memberKept!);

  // ── Who listens ───────────────────────────────────────────────────────────
  const heard = new Map<string, string[]>();
  const sockets: WebSocket[] = [];
  const listen = async (name: string, headers: Record<string, string>): Promise<void> => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers, origin: base });
    const frames: string[] = [];
    heard.set(name, frames);
    socket.on("message", (data) => frames.push(String(data)));
    await new Promise((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); });
    sockets.push(socket);
  };
  for (const [name, cookie] of [["the note's owner", olive.cookie], ["another owner", sam.cookie], ["a person the note is shared with", pat.cookie],
    ["a board member", cleo.cookie], ["a board member the note is shared with", mina.cookie]] as const) {
    await listen(name, { cookie });
  }

  // ── What the reading chat then does with what it read ─────────────────────
  const byRead = agent(read);
  // First: a compaction is refused while a message waits.
  await done("POST", "/api/compactions", byRead, { goal: `${WORDS.compaction} ${FIND}`, done: "nothing", next: "nothing" });
  await done("POST", `/api/sessions/${read}/message`, asOlive, { message: `${WORDS.message} ${FIND}` });
  registry.insertMessage(read, "user", `${WORDS.prompt} ${FIND}`);
  const attached = await done("POST", `/api/sessions/${read}/attachments`, byRead, {
    content: Buffer.from(`${WORDS.fileBody} ${FIND}`).toString("base64"), filename: `${WORDS.fileName}.txt`,
  });
  const file = attached.id as string;
  const filePath = attached.path as string;
  const message = registry.insertMessage(read, "assistant", `${WORDS.reply} ${FIND} is kept at ${filePath}`);
  await done("POST", `/api/sessions/${sent}/message`, byRead, { message: `${WORDS.sent} ${FIND}` });
  await rename(sent, WORDS.titleSent);
  // And a file a person gives one with a message, which was in no chat when it was uploaded.
  const givenFile = (await done("POST", "/api/files", asOlive, {
    content: Buffer.from(`${WORDS.givenBody} ${FIND}`).toString("base64"), filename: `${WORDS.givenName}.txt`,
  })).id as string;
  await done("POST", `/api/sessions/${sent}/message`, asOlive, { message: "neutral words", attachments: [givenFile] });
  const givenPath = registry.getFile(givenFile)!.path!;
  const spawned = (await done("POST", "/api/sessions", byRead, { prompt: `${WORDS.spawn} ${FIND}`, employee: "bob", parentSessionId: read })).id as string;
  const assignedTodo = async (title: string): Promise<string> => {
    const id = (await done("POST", "/api/work-items", asOlive, { title, department: "ops" })).workItem.id as string;
    await done("POST", `/api/work-items/${id}/assign`, asOlive, { assignee: "alice" });
    return id;
  };
  const todo = await assignedTodo("Neutral task");
  const delegationTodo = await assignedTodo("Neutral second task");
  const delegated = (await done("POST", "/api/delegations", byRead, { task: `${WORDS.delegation} ${FIND}`, employee: "bob", workItemId: delegationTodo })).sessionId as string;
  await idle();
  await rename(spawned, WORDS.titleSpawned);
  await rename(delegated, WORDS.titleDelegated);
  const copy = (await done("POST", `/api/sessions/${read}/duplicate`, asOlive, {})).id as string;
  await rename(copy, WORDS.titleCopy);
  db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo, read);

  const heartbeat = (await done("POST", "/api/heartbeats", byRead, { message: `${WORDS.heartbeat} ${FIND}`, everySeconds: 3600 })).id as string;
  const scheduled = (await done("POST", `/api/sessions/${read}/scheduled-messages`, asOlive, {
    message: `${WORDS.later} ${FIND}`, sendAt: new Date(Date.now() + 86_400_000).toISOString(),
  })).scheduledMessage.id as string;
  const decision = (await done("POST", "/api/decisions", byRead, { question: `${WORDS.question} ${FIND}?`, options: [{ label: "yes" }, { label: "no" }] })).decision.id as string;
  const cron = (await done("POST", "/api/cron", operator, { name: "Neutral job", schedule: "0 3 1 1 *", prompt: "neutral", enabled: false })).id as string;
  (await import("../../../cron/jobs.js")).appendRunLog(cron, {
    timestamp: new Date().toISOString(), jobId: cron, sessionId: read, status: "error", durationMs: 1, error: `${WORDS.runLog} ${FIND}`, resultPreview: `${WORDS.runLog} ${FIND}`,
  });
  (await import("../../../sessions/tool-details.js")).saveToolDetail(read, "tool_1", {
    input: `${WORDS.toolInput} ${FIND}`, output: `${WORDS.toolOutput} ${FIND}`, isError: false,
  } as never);

  // A board hook's run that started a chat, and the handoff of the compaction given up on.
  const hookRun = "hook_run_1";
  db.prepare(`INSERT INTO board_hook_runs (id, fire_id, hook, event, event_id, todo_id, action, status, session_id, payload, chain, started_at, started_ms)
    VALUES (?, 'fire_1', 'neutral', 'created', 'event_1', ?, 'spawn', 'ok', ?, '{}', '[]', ?, ?)`)
    .run(hookRun, todo, read, new Date().toISOString(), Date.now());
  const delivery = db.prepare("SELECT id FROM callback_deliveries WHERE target_session_id = ? LIMIT 1").pluck().get(read) as string;
  db.prepare("UPDATE callback_deliveries SET status = 'dead_letter', dead_lettered_at = ? WHERE id = ?").run(new Date().toISOString(), delivery);
  // Its conversation as the engine keeps it on this machine.
  const transcripts = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", "neutral");
  fs.mkdirSync(transcripts, { recursive: true });
  fs.writeFileSync(path.join(transcripts, "11111111-2222-4333-8444-555555555555.jsonl"), ["user", "assistant"]
    .map((type) => JSON.stringify({ type, message: { role: type, content: `${WORDS.transcript} ${FIND}` } })).join("\n"));

  const marked: World["marked"] = { read, sent, spawned, delegated, copy, memberChat, sharedMemberChat, memberKept, purged: gone, openRead, sealedRead, setter, below, ...handed };
  const notes: World["notes"] = { private: note, purged, open, sealed: openSealed };
  // The person's own waiting message, which only a person may edit.
  const queueItem = db.prepare("SELECT id FROM queue_items WHERE session_id = ? AND prompt LIKE ? LIMIT 1").pluck().get(read, `%${WORDS.message}%`) as string;

  // ── Who asks: people ──────────────────────────────────────────────────────
  await done("PATCH", `/api/people/${dee.id}`, asOlive, { status: "disabled" });
  const people: Reader[] = [
    { name: "the note's owner", may: true, account: olive.id, headers: asOlive, core: true },
    { name: "a person the note is shared with", may: true, opens: [], account: pat.id, headers: { cookie: pat.cookie } },
    { name: "the gateway's own token", may: true, token: true, headers: operator },
    { name: "another owner", may: false, account: sam.id, headers: { cookie: sam.cookie }, core: true },
    { name: "a board member", may: false, account: cleo.id, headers: { cookie: cleo.cookie }, core: true },
    { name: "a board member the note is shared with", may: true, opens: [], account: mina.id, headers: { cookie: mina.cookie }, core: true },
    { name: "a disabled account the note was shared with", may: false, headers: { cookie: dee.cookie } },
    { name: "nobody signed in", may: false, headers: {}, core: true },
  ];

  // ── Who asks: a chat of each kind in the FR-031 table ─────────────────────
  const { recordRequester } = await import("../../../calendar/privacy/requesters.js");
  const behind = await import("../../../calendar/privacy/session-people.js");
  let made = 0;
  const madeChat = (source: string, extra: Record<string, unknown> = {}): string => createSession({
    engine: "codex", source, sourceRef: `${source}:reader-${++made}`, sessionKey: `${source}:reader-${made}`, employee: "alice", title: `reader ${made}`, ...extra,
  } as never).id;
  const nobody = { people: ["nobody"], noteBehind: behind.NOTE_NOBODY };
  const chatReader = (name: string, may: boolean, sessionId: string, core = false, opens?: Reader["opens"]): Reader =>
    ({ name, may, sessionId, core, opens, headers: agent(sessionId) });
  const openOnly = ["open", "sealed"] as const;

  const ownerApp = await startChat(asOlive, "alice", "neutral owner chat");
  const spawnedByOwner = (await done("POST", "/api/sessions", agent(ownerApp), { prompt: "neutral child", employee: "bob", parentSessionId: ownerApp })).id as string;
  const otherApp = await startChat({ cookie: sam.cookie }, "alice", "neutral other chat");
  const delegatedBy = async (parent: string): Promise<string> =>
    (await done("POST", "/api/delegations", agent(parent), { task: "neutral task", employee: "bob", parentSessionId: parent })).sessionId as string;
  const delegatedByOwner = await delegatedBy(ownerApp);
  const delegatedByOther = await delegatedBy(otherApp);
  const mixed = await startChat(asOlive, "alice", "neutral mixed chat");
  await idle();
  await pause(mixed);
  await done("POST", `/api/sessions/${mixed}/message`, { cookie: sam.cookie }, { message: "neutral words from somebody else" });
  registry.recordEngineSessionId(ownerApp, "codex", "thread-of-the-owner");
  const copyOfOwner = (await done("POST", `/api/sessions/${ownerApp}/duplicate`, asOlive, {})).id as string;

  const connector = madeChat("slack", { people: ["@operator"], noteBehind: ["@operator"] });
  recordRequester(db, connector, { person: "@operator", source: "connector", scopeBoard: null });
  const dispatched = madeChat("web", { ...nobody });
  recordRequester(db, dispatched, { person: "@operator", source: "dispatch", scopeBoard: "ops" });
  const run = madeChat("calendar", { ...nobody });
  db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES ('run_1', '@operator', 'manual', 'applied', 'f', ?, ?)")
    .run(new Date().toISOString(), run);
  // A chat of each sort that another starts and records under a chat of the owner's: a caller may name its child's parent.
  const lent = await startChat(asOlive, "alice", "neutral lending chat");
  const app = madeChat("app", nobody);
  const startedByApp = (await done("POST", "/api/sessions", agent(app), { prompt: "neutral child", employee: "bob", parentSessionId: lent })).id as string;
  const delegatedByApp = (await done("POST", "/api/delegations", agent(app), { task: "neutral task", employee: "bob", parentSessionId: lent })).sessionId as string;
  const sealedChat = await startChat(asOlive, "sealer", "neutral sealed chat");
  const ownersAgent = (await done("POST", "/api/personal-employees", asOlive, { displayName: "Errands", persona: "Runs errands." })).name as string;
  const othersAgent = (await done("POST", "/api/personal-employees", { cookie: sam.cookie }, { displayName: "Chores", persona: "Does chores." })).name as string;
  const ownersAgentChat = await startChat(asOlive, ownersAgent, "neutral errand");
  // A board member's own agent, held to the tools of a chat: its person is not on the note.
  const { buildHeldChatTools } = await import("../../../mcp/held-chat-tools.js");
  const membersAgentChat = createSession({
    engine: "claude", source: "web", sourceRef: "web:member-agent", sessionKey: "web:member-agent", employee: errand, title: "a member's agent",
    held: { person: memberPerson(cleo), toolset: "held-chat", tools: buildHeldChatTools().map((tool) => tool.name) },
    people: [memberPerson(cleo)], noteBehind: [memberPerson(cleo)] as never,
  } as never).id;
  const othersAgentChat = await startChat({ cookie: sam.cookie }, othersAgent, "neutral chore");
  await idle();

  const chats: Reader[] = [
    chatReader("a chat the note's owner started", true, ownerApp, true),
    chatReader("a chat spawned by the owner's chat", true, spawnedByOwner),
    chatReader("a chat delegated by the owner's chat", true, delegatedByOwner),
    chatReader("a chat delegated by another owner's chat", false, delegatedByOther),
    chatReader("a copy of the owner's chat", true, copyOfOwner),
    chatReader("the owner's own agent", true, ownersAgentChat),
    chatReader("a connector's chat", true, connector),
    chatReader("another owner's chat", false, otherApp, true),
    chatReader("a chat somebody else wrote in", false, mixed, true),
    chatReader("a chat with nobody recorded behind it", false, madeChat("web")),
    chatReader("another owner's own agent", false, othersAgentChat),
    chatReader("a board member's own agent", false, membersAgentChat, true),
    chatReader("a chat dispatched on a Todo", false, dispatched, false, openOnly),
    chatReader("a cron job's chat", false, madeChat("cron", nobody), true, openOnly),
    chatReader("a board hook's chat", false, madeChat("hook", nobody), false, openOnly),
    chatReader("the board walk's chat", false, madeChat("cron", nobody), false, openOnly),
    chatReader("a scheduler run", false, run, false, openOnly),
    chatReader("a custom app's chat", false, app),
    chatReader("a chat a custom app's chat started under the owner's", false, startedByApp, true),
    chatReader("a chat a custom app's chat delegated under the owner's", false, delegatedByApp),
    chatReader("a chat of a closed department's agent", false, sealedChat, true, ["sealed"]),
  ];

  // A chat's own tool server may open the live feed too, with its identity: what it is sent is searched like a person's.
  // A closed department's chat is refused the feed altogether, which is the one refusal to expect.
  for (const reader of chats.filter((one) => !one.may)) {
    await listen(reader.name, reader.headers).catch((error: Error) => {
      if (reader.opens?.join() !== "sealed" || !error.message.includes("403")) throw error;
      heard.delete(reader.name);
    });
  }

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 250));
  await settle();

  // A message one chat sent another that still waits is reported to its sender after five minutes, which the long run
  // would take for a change a write had made. The message still waits; the watch no longer counts it.
  expect(db.prepare("UPDATE queue_items SET dedupe_key = 'planted:' || id WHERE status = 'pending' AND dedupe_key LIKE 'lateral:%'").run().changes).toBeGreaterThan(0);

  const { mayReadMarked } = await import("../access.js");
  const { personSlots } = await import("../../../calendar/privacy/readable.js");
  const mayRead: World["mayRead"] = (reader, name) => {
    if (reader.sessionId) {
      const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(reader.sessionId) as string | null;
      return mayReadMarked(db, { kind: "session", sessionId: reader.sessionId, employee }, notes[name]);
    }
    // Nobody signed in, a disabled account's cookie included, is refused before any note is asked about.
    const slots = reader.token ? ["@operator"] : reader.account ? personSlots(db, reader.account) : [];
    return mayReadMarked(db, { kind: "person", slots }, notes[name]);
  };
  const answered = new WeakMap<Reader, Hidden>();

  const world: World = {
    base, port, db, token, people, chats, marked, through: [waitingIn, above], notes, mayRead, ask, agent, heard, settle, idle, otherOwner: sam.id, noteOwner: olive.id,
    hiddenFrom(reader) {
      let hidden = answered.get(reader);
      if (hidden) return hidden;
      const kept = NOTES.filter((name) => !mayRead(reader, name));
      const held = MARKED.filter((name) => kept.includes(HOLDS(name)));
      // What else names the private note's chats: the records about the one that read it.
      const records = kept.includes("private") ? [heartbeat, scheduled, decision, queueItem, file, filePath, givenFile, givenPath, read.slice(0, 8)] : [];
      hidden = {
        words: new Set(kept.flatMap((name) => (name === "private" ? PRIVATE_WORDS : WORDS_OF[name]))),
        chats: new Set([...held, ...kept.map((name) => `the ${name} note`)]),
        ids: new Set([...held.map((name) => marked[name]), ...kept.map((name) => notes[name]), ...records]),
      };
      answered.set(reader, hidden);
      return hidden;
    },
    stoppedByAnyOwner: [marked.memberChat, marked.sharedMemberChat, marked.memberKept, marked.heldGiven, marked.heldStarted, marked.runTold],
    paused: (id) => queue!.isPaused(db.prepare("SELECT COALESCE(NULLIF(session_key, ''), source_ref) FROM sessions WHERE id = ?").pluck().get(id) as string),
    ids: {
      todo, delegationTodo, file, givenFile, givenPath, heartbeat, scheduled, decision, cron, queueItem, note, noteFile, message: String(message), hookRun, delivery, member: cleo.id, filePath, sharedMember: mina.id, belowTodo, belowFile,
    },
    async close() {
      for (const socket of sockets) socket.close();
      await cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
  for (const reader of [...people, ...chats]) world.hiddenFrom(reader);
  return world;
}
