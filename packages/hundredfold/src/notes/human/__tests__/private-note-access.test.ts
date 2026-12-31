import fs from "node:fs";
import path from "node:path";
import { GATEWAY_EVENTS } from "@hundredfold/gateway-events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildWorld, home, MARKED, WORDS, type Reader, type World } from "./access-world.js";
import { ask, bodyFor, complaint, found, inTurns, reads, state, writes, type Answer, type Method } from "./access-asking.js";
import { DECISIONS } from "./access-decisions.js";
import { inventory } from "./access-inventory.js";
import { canonical, CHAT_WRITES, EVENTS_NOT_DRIVEN, LISTED_TWICE, NOT_WRITTEN, ROUTES } from "./access-routes.js";
import { connect, socketComplaints } from "./access-sockets.js";
import { callTools, TOOLS, TOOLS_NOT_CALLED } from "./access-tools.js";

/**
 * SC-009 (specs/025-notes-canvas, T070): every route, live connection and agent tool the gateway has, asked by every kind of
 * person and chat, gives nothing of a private note to somebody who may not read it (FR-032). The gateway is real, the note
 * and the chats that hold its words are planted in it, and the paths come from its source.
 *
 * The normal run reads every route as the readers most likely to be let in by mistake, writes to every route as another
 * owner, and as the rest writes wherever a chat can be named. `HUNDREDFOLD_ACCESS_FULL=1` asks everything as every reader,
 * about every chat that holds the words. A chat's writes are asked on the paths listed in `CHAT_WRITES`, in either run.
 *
 * What it cannot see: a path assembled without any part of it being written where a path is compared; what a route does for
 * a body or a query it was not given; what an engine, a connector or a phone is sent; the remote connector's own door, which
 * needs a signed assertion; anything on disk, which a chat with a shell reads; what is logged while a real engine runs a
 * turn; a write not listed in `CHAT_WRITES`, which is not asked as a chat; and the routes `access-routes.ts` lists as not
 * asked.
 */

// Copying a session forks the engine's transcript, which no test session has.
vi.mock("../../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

const FULL = process.env.HUNDREDFOLD_ACCESS_FULL === "1";
/** In the normal run, who sends every write. The rest send the ones that name something of a chat. */
const WRITES_EVERYTHING = "another owner";
/** How long a test that asks everything may take. */
const LIMIT = FULL ? 600_000 : 180_000;

describe("the paths the gateway names", () => {
  const source = inventory();
  const named = new Set(source.literals.map((literal) => canonical(literal.value)));

  /** Whether a listed route is one the pattern matches. */
  const leads = (pattern: { value: string; flags: string }, route: string): boolean =>
    new RegExp(pattern.value, pattern.flags.replace("g", "")).test(route.replace(/:|\*/g, "x1"));

  it("are each in one of the three groups, and no group lists a path the source has lost", () => {
    expect([...named].filter((route) => !ROUTES.has(route)).sort()).toEqual([]);
    // A route a regular expression serves is named nowhere whole.
    expect([...ROUTES.keys()].filter((route) => !named.has(route) && !source.patterns.some((pattern) => leads(pattern, route))).sort()).toEqual([]);
    expect(LISTED_TWICE).toEqual([]);
  });

  it("that are regular expressions each lead to a listed one", () => {
    const lost = source.patterns.filter((pattern) => ![...ROUTES.keys()].some((route) => leads(pattern, route)));
    expect(lost.map(({ value, file }) => `${file}: /${value}/`)).toEqual([]);
  });

  it("are decided on by a part of them only where that has been looked at", () => {
    const taken = new Set(source.decisions.map(({ file, text }) => `${file} :: ${text}`));
    expect([...taken].filter((decision) => !DECISIONS.has(decision)).sort()).toEqual([]);
    expect([...DECISIONS.keys()].filter((decision) => !taken.has(decision)).sort()).toEqual([]);
  });
});

describe("a private note, asked for on a real gateway", () => {
  let world: World;
  let readers: Reader[];
  /** The routes some answer has shown to somebody who may read, and those reached at all. */
  const shown = new Set<string>();
  const reached = new Set<string>();
  const asked = [...ROUTES].filter(([, entry]) => entry.group !== "unasked").map(([route]) => route).filter((route) => route !== "/ws" && !route.startsWith("/ws/"));

  const note = (reader: Reader, answer: Answer): string | undefined => {
    const { status, text } = answer.reply;
    const route = answer.question.route;
    if (status !== 404 && status !== 405 && status !== 0) reached.add(route);
    if (!reader.may) return complaint(reader, answer);
    const seen = found(world, text, `${answer.question.url} ${JSON.stringify(answer.question.body ?? "")}`);
    if (status < 300 && seen.words.length + seen.ids.length > 0) shown.add(route);
    return undefined;
  };

  beforeAll(async () => {
    world = await buildWorld();
    readers = [...world.people, ...world.chats].filter((reader) => FULL || reader.core);
  }, 120_000);
  afterAll(async () => { await world?.close(); }, 30_000);

  /** Somebody who may read is asked only for what they can show; the operator, who holds the most, asks everything. */
  const asks = (reader: Reader, route: string): boolean =>
    FULL || !reader.may || reader.name === "the note's owner" || ROUTES.get(route)!.group === "checked" || route.startsWith("/api/member/");

  it("is given by no read to anybody who may not read it", async () => {
    const complaints: string[] = [];
    for (const reader of readers) {
      const questions = asked.filter((route) => asks(reader, route)).flatMap((route) => reads(world, route, FULL));
      const answers = await inTurns(questions, 16, (question) => ask(world, reader, question));
      complaints.push(...answers.flatMap((answer) => note(reader, answer) ?? []));
    }
    expect(complaints).toEqual([]);
  }, LIMIT);

  it("is neither given nor changed by any write of somebody who may not read it", async () => {
    const complaints: string[] = [];
    for (const reader of readers.filter((one) => !one.may)) {
      const stillSees = async (): Promise<number> => (await world.ask("GET", "/api/sessions", reader.headers)).status;
      const before = await stillSees();
      const paths = reader.sessionId ? asked.filter((route) => CHAT_WRITES.has(route)) : asked;
      const questions = paths.filter((route) => !(route in NOT_WRITTEN)).flatMap((route) => writes(world, route, FULL))
        .filter((question) => FULL || reader.name === WRITES_EVERYTHING || question.missing);
      // One at a time, so that a change names the write that made it.
      let held = state(world);
      for (const question of questions) {
        const answer = await ask(world, reader, question);
        const wrong = note(reader, answer);
        if (wrong) complaints.push(wrong);
        // A write that names no chat is checked with the others, at the end.
        if (!question.missing) continue;
        const now = state(world);
        if (now !== held) complaints.push(`${question.method} ${question.route} as ${reader.name} changed what a chat that holds the words has (answered ${answer.reply.status})`);
        held = now;
      }
      if (!reader.sessionId && state(world) !== held) complaints.push(`a write naming no chat, as ${reader.name}, changed what a chat that holds the words has`);
      // A write that signed them out would make every later answer to them empty.
      expect(await stillSees(), `${reader.name} is who they were`).toBe(before);
    }
    expect(complaints).toEqual([]);
  }, LIMIT);

  it("is given by no agent tool to a chat that may not read it", async () => {
    const belts = [
      ...(await import("../../../mcp/server.js")).buildTools({ notesEnabled: true, calendarEnabled: true }),
      ...(await import("../../../mcp/held-chat-tools.js")).buildHeldChatTools(),
      ...(await import("../../../mcp/board-walk-tools.js")).buildBoardWalkTools(),
      ...(await import("../../../mcp/calendar-run-tools.js")).buildCalendarRunTools(),
    ];
    const remote = (await import("../../../gateway/remote-mcp/profile.js")).buildRemoteMcpTools(true, undefined, true);
    // A tool nobody has said how to call fails here, whichever belt it is on.
    expect([...belts, ...remote].map((tool) => tool.name).filter((name) => !(name in TOOLS) && !TOOLS_NOT_CALLED.has(name))).toEqual([]);

    const complaints: string[] = [];
    /** The tools that gave a chat of the note's owner the words: without one, nothing here would have been seen. */
    const gave = new Set<string>();
    for (const reader of world.chats.filter((one) => FULL || one.core)) {
      for (const { name, words, ids } of await callTools(world, reader, belts)) {
        if (reader.may && words.length > 0) gave.add(name);
        const given = reader.may ? [] : [...words, ...(/work_item|cron/.test(name) ? [] : ids)];
        if (given.length > 0) complaints.push(`${name} as ${reader.name}: was given ${given.join(", ")}`);
      }
    }
    expect(complaints).toEqual([]);
    expect([...gave]).toEqual(expect.arrayContaining(["read_session", "search_messages", "search_sessions"]));
  }, 120_000);

  it("is given back to somebody who may read it by every route that is checked here, or takes their write", async () => {
    const person = (name: string): Reader => world.people.find((reader) => reader.name === name)!;
    const owner = person("the note's owner");
    const member = person("a board member the note is shared with");
    const { marked, ids } = world;
    // The reads of the others, by those the normal run leaves out, are the first test's. These are the writes, last
    // because they change the world, and in an order that leaves each the chat it needs.
    const proofs: Array<[reader: Reader, method: Method, route: string, url: string]> = [
      [owner, "POST", "/api/sessions/:/message", `/api/sessions/${marked.sent}/message`],
      [owner, "POST", "/api/sessions/:/attachments", `/api/sessions/${marked.read}/attachments`],
      [owner, "PATCH", "/api/scheduled-messages/:", `/api/scheduled-messages/${ids.scheduled}`],
      [owner, "POST", "/api/sessions/:/queue/pause", `/api/sessions/${marked.read}/queue/pause`],
      [owner, "PATCH", "/api/sessions/:/queue/:", `/api/sessions/${marked.read}/queue/${ids.queueItem}`],
      [owner, "POST", "/api/sessions/:/queue/resume", `/api/sessions/${marked.sent}/queue/resume`],
      [owner, "POST", "/api/sessions/:/duplicate", `/api/sessions/${marked.read}/duplicate`],
      [owner, "POST", "/api/sessions/:/archive", `/api/sessions/${marked.copy}/archive`],
      [owner, "POST", "/api/sessions/:/unarchive", `/api/sessions/${marked.copy}/unarchive`],
      [owner, "POST", "/api/sessions/:/stop", `/api/sessions/${marked.spawned}/stop`],
      [owner, "POST", "/api/sessions/:/reset", `/api/sessions/${marked.spawned}/reset`],
      [owner, "POST", "/api/sessions/bulk-delete", "/api/sessions/bulk-delete"],
    ];
    for (const [reader, method, route, url] of proofs) {
      const reply = await world.ask(method, url, reader.headers, bodyFor(route, marked.copy));
      if (reply.status < 300) { shown.add(route); reached.add(route); }
    }
    // Readers the normal run does not ask everything of, asked here only for what they can show.
    const questions = [...ROUTES].filter(([route, entry]) => entry.group === "checked" && route !== "/ws" && !shown.has(route));
    for (const [route] of questions) {
      for (const reader of [owner, member]) for (const question of reads(world, route, true)) note(reader, await ask(world, reader, question));
    }
    // Not proofs: these set off events that nothing above does, for the frames and the events to be searched after.
    await world.ask("POST", `/api/cron/${ids.cron}/trigger`, owner.headers, {});
    await world.ask("POST", `/api/member/chats/${marked.sharedMemberChat}/message`, member.headers, { message: "neutral words" });
    await world.ask("POST", `/api/member/chats/${marked.sharedMemberChat}/archive`, member.headers, {});
    fs.appendFileSync(path.join(home, "config.yaml"), "\n# read again\n");
    fs.mkdirSync(path.join(home, "skills", "neutral"), { recursive: true });
    fs.writeFileSync(path.join(home, "skills", "neutral", "SKILL.md"), "---\nname: neutral\ndescription: neutral\n---\n");
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const unproven = [...ROUTES].filter(([route, entry]) => entry.group === "checked" && route !== "/ws" && !shown.has(route)).map(([route]) => route);
    expect(unproven).toEqual([]);
  }, 120_000);

  it("was asked of no route that answered nobody, which would not have tested it", () => {
    expect(asked.filter((route) => !reached.has(route)).sort()).toEqual([]);
  });

  it("opens no terminal or voice socket on a chat that holds it for anybody who may not read it", async () => {
    const complaints: string[] = [];
    for (const reader of [...world.people, ...world.chats.filter((one) => FULL || one.core)].filter((one) => !one.may)) {
      complaints.push(...await socketComplaints(world, reader, "pty"), ...await socketComplaints(world, reader, "voice"));
    }
    expect(complaints).toEqual([]);
    const owner = world.people[0]!;
    expect((await connect(world, `/ws/pty/${world.marked.read}`, owner.headers)).opened, "the owner's terminal socket opens").toBe(true);
  }, 120_000);

  // Last, so that it reads what every request and write above set off.
  it("is in no live frame of anybody who may not read it", async () => {
    await world.settle();
    const others = world.chats.filter((reader) => !reader.may).map((reader) => reader.name);
    const complaints = ["sam", "cleo", ...others].flatMap((who) => world.heard.get(who)!.flatMap((frame) => {
      const { words, ids } = found(world, frame, "");
      const event = (JSON.parse(frame) as { event: string }).event;
      return words.length + ids.length > 0 ? [`/ws frame ${event} to ${who}: ${[...words, ...ids].join(", ")}`] : [];
    }));
    expect([...new Set(complaints)]).toEqual([]);
    expect(world.heard.get("sam")!.length, "the other owner's socket was listening").toBeGreaterThan(0);
    for (const who of ["olive", "pat"]) expect(found(world, world.heard.get(who)!.join(" "), "").words.length, `${who} heard the words`).toBeGreaterThan(0);
  });

  // The events about a chat that nothing here sets off, an engine's mostly, are put to the gateway's own filter.
  it("is withheld from another owner's socket under every event that names a chat", async () => {
    const { operatorMessages } = await import("../../../calendar/privacy/feed.js");
    const names = Object.values(GATEWAY_EVENTS).filter((event) => /^(session|queue|scheduled-messages):/.test(event));
    expect(names.length).toBeGreaterThan(10);
    const sent = (userId: string, event: string, sessionId: string): string | null => operatorMessages(() => world.db, event, { sessionId, message: WORDS.message })(
      () => ({ kind: "person", slots: [`user:${userId}`], owner: true }));
    const given = names.flatMap((event) => MARKED.filter((name) => sent(world.otherOwner, event, world.marked[name]) !== null).map((name) => `${event} of ${name}`));
    expect(given).toEqual([]);
  });

  // Last of those that ask, so that the log has all of it. The log is not sorted by reader: it may name a chat by its id and
  // a file by its name, and must hold nothing that was said in either.
  it("has no word of it and no title in the log, as written or as answered, and refuses it to a person who is not an owner", async () => {
    const routes = ["/api/logs", "/api/logs/tail"];
    const notOwners = world.people.filter((one) => /board member|disabled|nobody/.test(one.name));
    expect(notOwners.length).toBe(4);
    for (const reader of notOwners) {
      for (const route of routes) expect((await world.ask("GET", route, reader.headers)).status, `${route} as ${reader.name}`).toBeGreaterThanOrEqual(400);
    }
    // An owner is answered it, without which those refusals would say nothing. So is a chat, whatever it gets back being
    // searched with what was written.
    const answered: string[] = [];
    for (const reader of [world.people[0]!, ...world.chats]) {
      for (const route of routes) {
        const reply = await world.ask("GET", route, reader.headers);
        if (reader === world.people[0]) expect(reply.status, `${route} as ${reader.name}`).toBe(200);
        answered.push(reply.text.replaceAll("\\n", "\n"));
      }
    }
    // What came back is the log, or finding nothing in it says nothing.
    expect(answered.join()).toContain(world.marked.read);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const logs = path.join(home, "logs");
    const written = fs.readdirSync(logs).map((name) => fs.readFileSync(path.join(logs, name), "utf8")).join("\n");
    // It is the log of this run, or finding nothing in it says nothing.
    expect(written).toContain(world.marked.read);
    const names = new RegExp(`${WORDS.fileName}(-\\d+)?\\.txt`, "g");
    const said = [written, ...answered].join("\n").replace(names, "a file").split("\n")
      .flatMap((line) => Object.values(WORDS).filter((word) => line.includes(word)).map((word) => `${word}: ${line.slice(0, 200)}`));
    expect([...new Set(said)]).toEqual([]);
  }, 30_000);

  it("was listened for under every event the gateway sends, or says why one was not", () => {
    const heard = new Set([...world.heard.values()].flat().map((frame) => (JSON.parse(frame) as { event: string }).event));
    expect(Object.values(GATEWAY_EVENTS).filter((event) => !heard.has(event) && !(event in EVENTS_NOT_DRIVEN))).toEqual([]);
    // One that is driven now is taken off the list.
    expect(Object.keys(EVENTS_NOT_DRIVEN).filter((event) => heard.has(event))).toEqual([]);
  });
});
