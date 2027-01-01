import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";
import { decodeGatewayEvent } from "@hundredfold/gateway-events";

/**
 * What an owner's live socket is told when they are put on a private board, taken off it or given another role, on a
 * real gateway: `ada` runs the board, `ben` is put on it and taken off, `cat` is a third owner who is never on it, and
 * `mel` is a board member with a socket of their own kind.
 */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-board-access-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

interface Person { id: string; email: string; cookie: string; heard: string[]; socket?: WebSocket }

let base: string;
let token: string;
let cleanup: (() => Promise<void>) | undefined;
let ada: Person;
let ben: Person;
let cat: Person;
let mel: Person;
let todo: string;

const BOARD = "heron-merger";
const REFRESH = { event: "company:changed", payload: { entity: "department", action: "changed", id: "" } };
const MEMBER_REFRESH = { event: "company:changed", payload: { entity: "access" } };

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function call(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: any; cookies: string[] }> {
  const res = await fetch(`${base}${url}`, {
    method, headers: { ...headers, origin: base, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, cookies: res.headers.getSetCookie() };
}

async function as(person: Person, method: string, url: string, body?: unknown): Promise<any> {
  const reply = await call(method, url, { cookie: person.cookie }, body);
  if (reply.status >= 300) throw new Error(`${method} ${url} answered ${reply.status}: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function join(email: string, invite: Record<string, unknown>, url = "/api/people/invites"): Promise<Person> {
  const invited = await call("POST", url, { authorization: `Bearer ${token}` }, { email, ...invite });
  if (!invited.body?.link) throw new Error(`invite refused: ${invited.status} ${JSON.stringify(invited.body)}`);
  const accepted = await call("POST", "/api/auth/invites/accept", {}, {
    token: invited.body.link.split("#")[1], displayName: email.split("@")[0], password: "correct horse battery staple",
  });
  if (accepted.status !== 200) throw new Error(`accept refused: ${accepted.status}`);
  const { initDb } = await import("../../shared/db.js");
  const id = initDb().prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string;
  return { id, email, cookie: accepted.cookies.map((c) => c.split(";")[0]).join("; "), heard: [] };
}

async function listen(person: Person): Promise<void> {
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { cookie: person.cookie }, origin: base });
  socket.on("message", (data) => person.heard.push(String(data)));
  await new Promise((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); });
  person.socket = socket;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

/**
 * The company changes a socket heard, without the time each frame carries. Every frame must pass the web app's shared
 * decoder; the gateway's own background frames (`engines:updated`) arrive whenever they are ready and are left out.
 */
const changesHeard = (person: Person): unknown[] => person.heard
  .map((raw) => {
    const { ts: _ts, ...frame } = JSON.parse(raw);
    // The web app drops a frame the decoder refuses, and would then read nothing again.
    expect(decodeGatewayEvent(frame), raw).not.toBeNull();
    return frame;
  })
  .filter((frame) => frame.event === "company:changed");

/** What each person's socket heard of the company while `act` ran. */
async function during(act: () => Promise<unknown>): Promise<Record<"ada" | "ben" | "cat" | "mel", unknown[]>> {
  await settle();
  for (const person of [ada, ben, cat, mel]) person.heard.length = 0;
  await act();
  await settle();
  return { ada: changesHeard(ada), ben: changesHeard(ben), cat: changesHeard(cat), mel: changesHeard(mel) };
}

const add = (person: Person, role: string) => as(ada, "POST", `/api/boards/${BOARD}/invites`, { email: person.email, role });
const remove = (person: Person) => as(ada, "DELETE", `/api/boards/${BOARD}/members/${person.id}`);
/** The Todos this owner's list gives, which the frame makes the app read again. */
const todoIds = async (person: Person): Promise<string[]> => (await as(person, "GET", "/api/work-items")).workItems.map((item: any) => item.id);

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1", authRequired: true },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Board access", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, calendar: { enabled: true, timeZone: "Europe/London" }, logging: { level: "error", stdout: false },
  }));
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
  ensureDepartmentRegistered("ops");
  token = (await import("../auth.js")).readGatewayAuthToken(tmpHome) ?? "";
  ada = await join("ada@example.test", { instanceRole: "owner" });
  // Until one account is confirmed as the operator's, every owner stands for the operator and is on ada's boards.
  await as(ada, "PATCH", "/api/calendar/operator-account", { accountId: ada.id, confirm: true });
  ben = await join("ben@example.test", { instanceRole: "owner" });
  cat = await join("cat@example.test", { instanceRole: "owner" });
  mel = await join("mel@example.test", { role: "viewer" }, "/api/boards/ops/invites");
  // Named as its slug, so no department file is written for the org watcher to announce part-way through a test.
  await as(ada, "POST", "/api/boards", { name: BOARD });
  todo = (await as(ada, "POST", "/api/work-items", { title: "Kept quiet", department: BOARD })).workItem.id;
  for (const person of [ada, ben, cat, mel]) await listen(person);
}, 90_000);

afterAll(async () => {
  for (const person of [ada, ben, cat, mel]) person?.socket?.close();
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

describe("an owner's live socket when who is on a private board changes", () => {
  it("is told to read again when they are added, given another role and taken off, and is never told which board", async () => {
    expect(await todoIds(ben)).not.toContain(todo);

    const added = await during(() => add(ben, "viewer"));
    expect(added).toEqual({ ada: [], ben: [REFRESH], cat: [], mel: [] });
    expect(await todoIds(ben)).toContain(todo);

    const changed = await during(() => as(ada, "PATCH", `/api/boards/${BOARD}/members/${ben.id}`, { role: "collaborator" }));
    expect(changed).toEqual({ ada: [], ben: [REFRESH], cat: [], mel: [] });

    const removed = await during(() => remove(ben));
    expect(removed).toEqual({ ada: [], ben: [REFRESH], cat: [], mel: [] });
    expect(await todoIds(ben)).not.toContain(todo);
    expect(await todoIds(ada)).toContain(todo);
  });

  it("reaches every window they have open", async () => {
    const second: Person = { ...ben, heard: [] };
    await listen(second);
    await during(() => add(ben, "viewer"));
    await during(() => remove(ben));
    second.socket?.close();
    expect(changesHeard(second)).toEqual([REFRESH, REFRESH]);
  });

  it("hears nothing of a change that is refused", async () => {
    const heard = await during(async () => {
      expect((await call("DELETE", `/api/boards/${BOARD}/members/${ben.id}`, { cookie: ada.cookie })).status).toBe(404);
      expect((await call("DELETE", `/api/boards/${BOARD}/members/${ada.id}`, { cookie: ada.cookie })).status).toBe(409);
    });
    expect(heard).toEqual({ ada: [], ben: [], cat: [], mel: [] });
  });

  it("leaves a board member's socket as it was, and says nothing of them to the owners", async () => {
    expect(await during(() => add(mel, "viewer"))).toEqual({ ada: [], ben: [], cat: [], mel: [MEMBER_REFRESH] });
    expect(await during(() => remove(mel))).toEqual({ ada: [], ben: [], cat: [], mel: [MEMBER_REFRESH] });
  });
});

describe("the operator's live socket when who owns a member's private board changes", () => {
  const LET = "otter-lease";
  let nia: Person;
  let ove: Person;
  let theirs: string;

  /**
   * As `during`, keeping of the operator's frames the department ones alone: they are on the company's calendar and, once
   * on the board, hear of its Todos too. The other owners are compared on everything.
   */
  const ofAccess = async (act: () => Promise<unknown>) => {
    const heard = await during(act);
    return { ...heard, ada: heard.ada.filter((frame: any) => frame.payload.entity === "department") };
  };
  const addToTheirs = (person: Person, role: string) => as(ada, "POST", `/api/boards/${LET}/invites`, { email: person.email, role });
  const instanceRole = (person: Person, value: string) => as(ada, "PATCH", `/api/people/${person.id}`, { instanceRole: value });

  beforeAll(async () => {
    nia = await join("nia@example.test", { role: "viewer" }, "/api/boards/ops/invites");
    ove = await join("ove@example.test", { role: "viewer" }, "/api/boards/ops/invites");
    await as(nia, "POST", "/api/member/boards", { name: LET });
    theirs = (await as(nia, "POST", `/api/member/boards/${LET}/todos`, { title: "Theirs alone" })).workItem.id;
    await listen(ove);
  }, 30_000);
  afterAll(() => { ove?.socket?.close(); });

  it("is told to read again when the only member owning the board is deleted", async () => {
    expect(await todoIds(ada)).not.toContain(theirs);

    const deleted = await ofAccess(() => as(ada, "DELETE", `/api/people/${nia.id}`));

    expect(deleted).toEqual({ ada: [REFRESH], ben: [], cat: [], mel: [] });
    expect(await todoIds(ada)).toContain(theirs);
    expect(await todoIds(cat)).not.toContain(theirs);
  });

  it("is told to read again when a member is made the board's owner", async () => {
    ove.heard.length = 0;

    const made = await ofAccess(() => addToTheirs(ove, "owner"));

    expect(made).toEqual({ ada: [REFRESH], ben: [], cat: [], mel: [] });
    expect(changesHeard(ove)).toEqual([MEMBER_REFRESH]);
    expect(await todoIds(ada)).not.toContain(theirs);
  });

  it("hears nothing of a change that leaves the operator where they were", async () => {
    // The operator is off the board now, so its sharing is closed to them: the member who owns it makes these.
    const asOve = (method: string, url: string, body?: unknown) => as(ove, method, `/api/member/boards/${LET}${url}`, body);
    const heard = await ofAccess(async () => {
      await asOve("POST", "/invites", { email: mel.email, role: "viewer" });
      await asOve("PATCH", `/members/${mel.id}`, { role: "collaborator" });
      await asOve("DELETE", `/members/${mel.id}`);
    });

    expect(heard).toMatchObject({ ada: [], ben: [], cat: [] });
  });

  it("is told to read again when the board's owner is made an instance owner, and when that is undone", async () => {
    const promoted = await ofAccess(() => instanceRole(ove, "owner"));
    expect(promoted).toEqual({ ada: [REFRESH], ben: [], cat: [], mel: [] });
    expect(await todoIds(ada)).toContain(theirs);

    const demoted = await ofAccess(() => instanceRole(ove, "member"));
    expect(demoted).toEqual({ ada: [REFRESH], ben: [], cat: [], mel: [] });
    expect(await todoIds(ada)).not.toContain(theirs);
  });

  it("is told once of a board a member makes, which was never theirs", async () => {
    const pia = await join("pia@example.test", { role: "viewer" }, "/api/boards/ops/invites");

    const made = await ofAccess(() => as(pia, "POST", "/api/member/boards", { name: "wren-audit" }));

    expect(made).toMatchObject({ ada: [REFRESH], ben: [REFRESH], cat: [REFRESH] });
  });

  it("is told to read again when the last member owning the board leaves it to an instance owner", async () => {
    const rae = await join("rae@example.test", { role: "viewer" }, "/api/boards/ops/invites");
    const sol = await join("sol@example.test", { role: "viewer" }, "/api/boards/ops/invites");
    const board = "/api/member/boards/tern-survey";
    await as(rae, "POST", "/api/member/boards", { name: "tern-survey" });
    const left = (await as(rae, "POST", `${board}/todos`, { title: "Left behind" })).workItem.id;
    await as(rae, "POST", `${board}/invites`, { email: sol.email, role: "owner" });
    await instanceRole(sol, "owner");
    expect(await todoIds(ada)).not.toContain(left);

    const gone = await ofAccess(() => as(rae, "DELETE", `${board}/members/${rae.id}`));

    expect(gone).toEqual({ ada: [REFRESH], ben: [], cat: [], mel: [] });
    expect(await todoIds(ada)).toContain(left);
  });
});

describe("the owners' live sockets when who the operator is changes", () => {
  const OPERATORS = "quay-lease";
  const BENS = "plover-plans";
  /** Whoever holds the gateway's own token, who is always the operator. */
  let gate: Person;
  let operators: string;
  let bens: string;
  let adas: string;

  const choose = (person: Person, body: Record<string, unknown>) => as(person, "PATCH", "/api/calendar/operator-account", body);
  /** As `during`, with the gateway's own socket, and the department frames alone: a calendar's readers change with the operator too. */
  const ofBoards = async (act: () => Promise<unknown>) => {
    gate.heard.length = 0;
    const heard = { ...await during(act), gate: changesHeard(gate) };
    return Object.fromEntries(Object.entries(heard).map(([name, frames]) => [name, frames.filter((frame: any) => frame.payload.entity === "department")]));
  };
  /** Which of the three boards' Todos each owner's list gives. */
  const reads = async (person: Person) => {
    const ids = await todoIds(person);
    return { operators: ids.includes(operators), adas: ids.includes(adas), bens: ids.includes(bens) };
  };
  const byToken = async (url: string, body: unknown) => (await call("POST", url, { authorization: `Bearer ${token}` }, body)).body;

  beforeAll(async () => {
    adas = todo;
    await byToken("/api/boards", { name: OPERATORS });
    operators = (await byToken("/api/work-items", { title: "The operator's alone", department: OPERATORS })).workItem.id;
    await as(ben, "POST", "/api/boards", { name: BENS });
    bens = (await as(ben, "POST", "/api/work-items", { title: "Ben's alone", department: BENS })).workItem.id;
    gate = { id: "", email: "", cookie: "", heard: [] };
    gate.socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { authorization: `Bearer ${token}` }, origin: base });
    gate.socket.on("message", (data) => gate.heard.push(String(data)));
    await new Promise((resolve, reject) => { gate.socket!.on("open", resolve); gate.socket!.on("error", reject); });
  }, 30_000);
  afterAll(() => { gate?.socket?.close(); });

  it("tells both sides of a hand-over once, and no one else", async () => {
    expect(await reads(ada)).toEqual({ operators: true, adas: true, bens: false });
    expect(await reads(ben)).toEqual({ operators: false, adas: false, bens: true });

    const heard = await ofBoards(() => choose(ada, { accountId: ben.id, confirm: true }));

    // The operator is off the board ada made and on the one ben made, so the gateway's own socket is told too.
    expect(heard).toEqual({ ada: [REFRESH], ben: [REFRESH], cat: [], mel: [], gate: [REFRESH] });
    expect(await reads(ada)).toEqual({ operators: false, adas: true, bens: false });
    expect(await reads(ben)).toEqual({ operators: true, adas: false, bens: true });
    expect(await reads(cat)).toEqual({ operators: false, adas: false, bens: false });
  });

  it("says nothing when the operator confirms again, or is refused", async () => {
    const heard = await ofBoards(async () => {
      await choose(ben, { accountId: ben.id, confirm: true });
      expect((await call("PATCH", "/api/calendar/operator-account", { cookie: cat.cookie }, { accountId: cat.id, confirm: true })).status).toBe(403);
    });
    expect(heard).toEqual({ ada: [], ben: [], cat: [], mel: [], gate: [] });
  });

  it("tells every owner once when the choice is unset, which shares everything again", async () => {
    const heard = await ofBoards(() => choose(ben, { accountId: null, share: true }));

    expect(heard).toEqual({ ada: [REFRESH], ben: [REFRESH], cat: [REFRESH], mel: [], gate: [REFRESH] });
    for (const owner of [ada, ben, cat]) expect(await reads(owner)).toEqual({ operators: true, adas: true, bens: true });
  });

  it("says nothing of a choice nobody has confirmed, which closes nothing", async () => {
    expect(await ofBoards(() => choose(ada, { accountId: ada.id }))).toEqual({ ada: [], ben: [], cat: [], mel: [], gate: [] });
  });

  it("tells every owner whose boards close when an account is confirmed", async () => {
    const heard = await ofBoards(() => choose(ada, { accountId: ada.id, confirm: true }));

    expect(heard).toEqual({ ada: [REFRESH], ben: [REFRESH], cat: [REFRESH], mel: [], gate: [REFRESH] });
    expect(await reads(ada)).toEqual({ operators: true, adas: true, bens: false });
    expect(await reads(ben)).toEqual({ operators: false, adas: false, bens: true });
    expect(await reads(cat)).toEqual({ operators: false, adas: false, bens: false });
  });
});
