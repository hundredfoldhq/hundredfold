import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";

/**
 * The world the access test asks about (specs/025-notes-canvas, SC-009, T070): a real gateway on its own port with its
 * own temporary home, the operator's note, the chats that have read it or been handed it by one that had, and every kind
 * of person and chat there is to ask.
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
export const WORDS = {
  noteTitle: "zqnotetitle", noteBody: "zqnotebody",
  prompt: "zqfirstprompt", reply: "zqreply", message: "zqqueued", sent: "zqsent", spawn: "zqspawned", delegation: "zqdelegated",
  fileName: "zqfilename", fileBody: "zqfilebody", heartbeat: "zqheartbeat", later: "zqlater", question: "zqquestion",
  compaction: "zqcompaction", runLog: "zqrunlog", toolInput: "zqtoolinput", toolOutput: "zqtooloutput",
  transcript: "zqtranscript", memberChat: "zqmemberchat", sharedMemberChat: "zqsharedmember", purged: "zqpurged",
  titleRead: "zqtitleread", titleSent: "zqtitlesent", titleSpawned: "zqtitlespawned", titleDelegated: "zqtitledelegated",
  titleCopy: "zqtitlecopy", titleMember: "zqtitlemember", titleSharedMember: "zqtitleshared", titlePurged: "zqtitlepurged",
} as const;

/** The chats that hold the note's words: the one that read it, and those it handed them to. */
export const MARKED = ["read", "sent", "spawned", "delegated", "copy", "memberChat", "sharedMemberChat", "purged"] as const;
export type MarkedChat = (typeof MARKED)[number];

export interface Reply { status: number; text: string; headers: Record<string, string> }

export interface Reader {
  name: string;
  /** Whether FR-031 and FR-033 let them read the note, with the operator's account confirmed. */
  may: boolean;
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
  /** What else a path can name: each stands in one of its segments. */
  /** The account of the other owner, who is not on the note. */
  otherOwner: string;
  ids: {
    todo: string; delegationTodo: string; heartbeat: string; scheduled: string; decision: string; cron: string;
    queueItem: string; note: string; message: string; hookRun: string; delivery: string; member: string; filePath: string;
  };
  /** A request of the gateway with whatever headers say who is asking. */
  ask(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<Reply>;
  agent(sessionId: string): Record<string, string>;
  /** Everything heard on each person's live socket since it was opened. */
  heard: Map<string, string[]>;
  settle(): Promise<void>;
  close(): Promise<void>;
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
  fs.writeFileSync(path.join(home, "config.yaml"), yaml.dump({
    // Sign-in is on, as it is by default: without it everybody on the machine is the operator.
    gateway: {
      port, host: "127.0.0.1",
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
      default: "codex", codex: { bin: "codex", model: "gpt-5.6-sol" }, claude: { bin: "claude", model: "sonnet" },
      ...Object.fromEntries(["antigravity", "grok", "hermes", "pi", "opencode", "musecode"].map((engine) => [engine, { bin: path.join(home, "no-such-engine"), model: "none" }])),
    },
    portal: { portalName: "Note access", setupComplete: true }, connectors: {}, mcp: {}, sessions: {}, voice: { enabled: true },
    calendar: { enabled: true, timeZone: "Europe/London" }, // At the level that writes the most, since the log is searched for the words.
    logging: { level: "debug", stdout: false, file: true },
  }));
}

export async function buildWorld(): Promise<World> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  writeHome(port);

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
      headers: { origin: base, ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // A stream is left once it has begun: what it opens with is what is searched.
    const text = res.headers.get("content-type")?.includes("text/event-stream") ? "" : await res.text();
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

  // ── The note ──────────────────────────────────────────────────────────────
  const { makeNote, markNote } = await import("../../../calendar/__tests__/note-marks-fixture.js");
  const note = makeNote(db, { owner: "@operator", title: `${WORDS.noteTitle} ${FIND}`, sharedWith: [`user:${pat.id}`, `user:${dee.id}`, `user:${mina.id}`] });
  const num = db.prepare("SELECT num FROM human_notes WHERE id = ?").pluck().get(note) as number;
  db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(num, `${WORDS.noteTitle} ${FIND}`, `${WORDS.noteBody} ${FIND}`);
  db.prepare("INSERT INTO human_note_docs (note_id, state) VALUES (?, ?)").run(note, Buffer.from(`${WORDS.noteBody} ${FIND}`));
  db.prepare("INSERT INTO human_note_versions (id, note_id, at, state) VALUES ('ver_1', ?, ?, ?)").run(note, new Date().toISOString(), Buffer.from(WORDS.noteBody));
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
  // Claude, whose conversations are the ones a chat can compact.
  db.prepare("UPDATE sessions SET engine = 'claude', model = 'sonnet' WHERE id = ?").run(read);
  registry.recordEngineSessionId(read, "claude", "11111111-2222-4333-8444-555555555555");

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
  for (const [name, cookie] of [["olive", olive.cookie], ["sam", sam.cookie], ["pat", pat.cookie], ["cleo", cleo.cookie], ["mina", mina.cookie]] as const) {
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
  const filePath = attached.path as string;
  const message = registry.insertMessage(read, "assistant", `${WORDS.reply} ${FIND} is kept at ${filePath}`);
  await done("POST", `/api/sessions/${sent}/message`, byRead, { message: `${WORDS.sent} ${FIND}` });
  await rename(sent, WORDS.titleSent);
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
  await idle();

  const marked: World["marked"] = { read, sent, spawned, delegated, copy, memberChat, sharedMemberChat, purged: gone };
  // The person's own waiting message, which only a person may edit.
  const queueItem = db.prepare("SELECT id FROM queue_items WHERE session_id = ? AND prompt LIKE ? LIMIT 1").pluck().get(read, `%${WORDS.message}%`) as string;

  // ── Who asks: people ──────────────────────────────────────────────────────
  await done("PATCH", `/api/people/${dee.id}`, asOlive, { status: "disabled" });
  const people: Reader[] = [
    { name: "the note's owner", may: true, headers: asOlive, core: true },
    { name: "a person the note is shared with", may: true, headers: { cookie: pat.cookie } },
    { name: "the gateway's own token", may: true, headers: operator },
    { name: "another owner", may: false, headers: { cookie: sam.cookie }, core: true },
    { name: "a board member", may: false, headers: { cookie: cleo.cookie }, core: true },
    { name: "a board member the note is shared with", may: true, headers: { cookie: mina.cookie }, core: true },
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
  const chatReader = (name: string, may: boolean, sessionId: string, core = false): Reader => ({ name, may, sessionId, core, headers: agent(sessionId) });

  const ownerApp = await startChat(asOlive, "alice", "neutral owner chat");
  const spawnedByOwner = (await done("POST", "/api/sessions", agent(ownerApp), { prompt: "neutral child", employee: "bob", parentSessionId: ownerApp })).id as string;
  const otherApp = await startChat({ cookie: sam.cookie }, "alice", "neutral other chat");
  const mixed = await startChat(asOlive, "alice", "neutral mixed chat");
  await idle();
  await pause(mixed);
  await done("POST", `/api/sessions/${mixed}/message`, { cookie: sam.cookie }, { message: "neutral words from somebody else" });
  registry.recordEngineSessionId(ownerApp, "codex", "thread-of-the-owner");
  const copyOfOwner = (await done("POST", `/api/sessions/${ownerApp}/duplicate`, asOlive, {})).id as string;

  const connector = madeChat("slack", { people: ["@operator"], noteBehind: ["@operator"] });
  recordRequester(db, connector, { person: "@operator", source: "connector", scopeBoard: null });
  const dispatched = madeChat("todo", { ...nobody });
  recordRequester(db, dispatched, { person: "@operator", source: "dispatch", scopeBoard: "ops" });
  const run = madeChat("calendar", { ...nobody });
  db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES ('run_1', '@operator', 'manual', 'applied', 'f', ?, ?)")
    .run(new Date().toISOString(), run);
  const ownersAgent = (await done("POST", "/api/personal-employees", asOlive, { displayName: "Errands", persona: "Runs errands." })).name as string;
  const othersAgent = (await done("POST", "/api/personal-employees", { cookie: sam.cookie }, { displayName: "Chores", persona: "Does chores." })).name as string;
  const ownersAgentChat = await startChat(asOlive, ownersAgent, "neutral errand");
  // A board member's own agent, held to the tools of a chat: its person is not on the note.
  const { buildHeldChatTools } = await import("../../../mcp/held-chat-tools.js");
  const membersAgentChat = createSession({
    engine: "claude", source: "web", sourceRef: "web:member-agent", sessionKey: "web:member-agent", employee: "cleos-helper", title: "a member's agent",
    held: { person: memberPerson(cleo), toolset: "held-chat", tools: buildHeldChatTools().map((tool) => tool.name) },
    people: [memberPerson(cleo)], noteBehind: [memberPerson(cleo)] as never,
  } as never).id;
  const othersAgentChat = await startChat({ cookie: sam.cookie }, othersAgent, "neutral chore");
  await idle();

  const chats: Reader[] = [
    chatReader("a chat the note's owner started", true, ownerApp, true),
    chatReader("a chat spawned by the owner's chat", true, spawnedByOwner),
    chatReader("a copy of the owner's chat", true, copyOfOwner),
    chatReader("the owner's own agent", true, ownersAgentChat),
    chatReader("a connector's chat", true, connector),
    chatReader("another owner's chat", false, otherApp, true),
    chatReader("a chat somebody else wrote in", false, mixed, true),
    chatReader("a chat with nobody recorded behind it", false, madeChat("web"), true),
    chatReader("another owner's own agent", false, othersAgentChat),
    chatReader("a board member's own agent", false, membersAgentChat, true),
    chatReader("a chat dispatched on a Todo", false, dispatched, true),
    chatReader("a cron job's chat", false, madeChat("cron", nobody), true),
    chatReader("a board hook's chat", false, madeChat("hook", nobody)),
    chatReader("the board walk's chat", false, madeChat("board-walk", nobody)),
    chatReader("a scheduler run", false, run),
    chatReader("a custom app's chat", false, madeChat("app", nobody)),
  ];

  // A chat's own tool server may open the live feed too, with its identity: what it is sent is searched like a person's.
  for (const reader of chats.filter((one) => !one.may)) await listen(reader.name, reader.headers);

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 250));
  await settle();

  return {
    base, port, db, token, people, chats, marked, ask, agent, heard, settle, otherOwner: sam.id,
    ids: {
      todo, delegationTodo, heartbeat, scheduled, decision, cron, queueItem, note, message: String(message), hookRun, delivery, member: cleo.id, filePath,
    },
    async close() {
      for (const socket of sockets) socket.close();
      await cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}
