import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GATEWAY_EVENTS } from "@hundredfold/gateway-events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildWorld, home, MARKED, WORDS, type Reader, type World } from "./access-planted.js";
import type { StartHelper } from "../helper-host.js";
import { ask, asksForHidden, bodyFor, changed, complaint, found, inTurns, kept, reads, state, writes, type Answer, type Method, type Question } from "./access-asking.js";
import { DECISIONS, PATTERNS } from "./access-decisions.js";
import { inventory, sourceFiles } from "./access-inventory.js";
import { canonical, EVENTS_NOT_DRIVEN, EVENTS_SENT_LATE, LISTED_TWICE, NOT_REACHED, NOT_WRITTEN, ROUTES } from "./access-routes.js";
import { connect, noteComplaints, socketComplaints } from "./access-sockets.js";
import { ENDS, handOnSites } from "./access-calls.js";
import { HAND_ON_CALLS } from "./access-hand-ons.js";
import { callTools, everyToolBuilt, illFitting, READING, TOOLS } from "./access-tools.js";

/**
 * SC-009 (specs/025-notes-canvas, T070): every route, live connection and agent tool the gateway has, asked by every kind of
 * person and chat, gives nothing of a note to somebody who may not read it (FR-032). The gateway is real, the notes and the
 * chats that hold their words are planted in it, who may read which is what `access.ts` answers, and the paths come from
 * the gateway's source.
 *
 * The normal run reads every route as the readers most likely to be let in by mistake, writes to every route as another
 * owner, and as the rest sends the writes that name what is kept from them. `HUNDREDFOLD_ACCESS_FULL=1` asks everything as
 * every reader, about every chat that holds the words. A chat sends the writes on every route, as a person does.
 *
 * What it cannot see: a path assembled without any part of it being written where a path is compared, one judged inside a
 * function that is handed it under another name and only answers yes or no, one cut up by a helper of its own or kept on an
 * object, one looked up with `Object.hasOwn`, or a new value of a parameter in a listed path; a run's earlier words withheld
 * for a note alone, a question refused in a chat the operator may not open, what a stop says of background tasks, a mark
 * written where none belongs, or which of two refusals a person's own agent is given about a Todo's chat;
 * what a route does for a body or a query it was not given; what an engine, a connector or a phone is sent; the remote
 * connector's own door, which needs a signed assertion; anything on disk, which a chat with a shell reads; what is logged
 * while a real engine runs a turn; and the routes `access-routes.ts` lists as not asked.
 */

// The notes helper is a process of the built gateway, and a route that reads a note needs one: it runs in this process.
const helper = vi.hoisted(() => ({ start: undefined as undefined | StartHelper }));
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}));

// Copying a session forks the engine's transcript, which no test session has.
vi.mock("../../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

const FULL = process.env.HUNDREDFOLD_ACCESS_FULL === "1";
/** In the normal run, who sends every write. The rest send the ones that name something of a chat. */
const WRITES_EVERYTHING = "another owner";
/** How long a test that asks everything may take. */
const LIMIT = FULL ? 1_800_000 : 300_000;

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

  it("that are regular expressions have each been looked at, and lead to a listed one", () => {
    const lost = source.patterns.filter((pattern) => ![...ROUTES.keys()].some((route) => leads(pattern, route)));
    expect(lost.map(({ value, file }) => `${file}: /${value}/`)).toEqual([]);
    const written = new Set(source.patterns.map(({ value, flags, file }) => `${file} :: /${value}/${flags}`));
    expect([...written].filter((pattern) => !PATTERNS.has(pattern)).sort()).toEqual([]);
    expect([...PATTERNS.keys()].filter((pattern) => !written.has(pattern)).sort()).toEqual([]);
  });

  it("hand a note's mark on only by the calls the compiler finds, each listed with what would show it missing", () => {
    const { sites, ended } = handOnSites();
    const found: Record<string, number> = {};
    for (const { key } of sites) found[key] = (found[key] ?? 0) + 1;
    expect(found).toEqual(Object.fromEntries(Object.entries(HAND_ON_CALLS).map(([call, [calls]]) => [call, calls])));
    expect(ended).toEqual(Object.keys(ENDS).sort());
  }, 60_000);

  it("write a note's mark in one place, which is where the walk starts", () => {
    const writing = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+session_note_marks\b/gi;
    const written = sourceFiles().flatMap((file) => (fs.readFileSync(file, "utf-8").match(writing) ?? []).map(() => path.basename(file)));
    expect(written).toEqual(["marks.ts"]);
  });

  it("are seen being decided on however a route is written", () => {
    const written = [
      'const part = pathname.split("/")[2]; table[part]?.();',
      'let part; part = pathname.split("/")[2]; if (part === "peek") answer();',
      'for (const part of pathname.split("/")) if (part === "peek") answer();',
      'if (pathname.split("/").some((part) => part === "peek")) answer();',
      'if (tail(pathname) === "peek") answer();',
      'const { pathname: asked } = url; if (asked.endsWith("/peek")) answer();',
      'function route({ pathname: asked }) { if (asked.endsWith("/peek")) answer(); }',
      'switch (pathname.split("/")[2]) { case "peek": answer(); }',
      'const [, , part] = pathname.split("/"); if (PARTS.has(part)) answer();',
    ];
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-written-"));
    const unseen = written.filter((code, at) => {
      const file = path.join(folder, `${at}.ts`);
      fs.writeFileSync(file, code);
      return inventory([file]).decisions.length === 0;
    });
    fs.rmSync(folder, { recursive: true, force: true });
    expect(unseen).toEqual([]);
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

  /** Past the refusal: an answer that says nothing of who asked is all a route has given that answers no more than this. */
  const letIn = (status: number): boolean => ![0, 401, 403, 404, 405].includes(status);
  const note = (reader: Reader, answer: Answer): string | undefined => {
    const { status, text } = answer.reply;
    const route = answer.question.route;
    if (reader.may) {
      if (!reader.sessionId && letIn(status)) reached.add(route);
      const seen = found(world, text, `${answer.question.url} ${JSON.stringify(answer.question.body ?? "")}`);
      if (status < 300 && seen.words.length + seen.ids.length > 0) shown.add(route);
    }
    return complaint(reader, answer);
  };
  const everyone = (): Reader[] => [...world.people, ...world.chats];

  beforeAll(async () => {
    helper.start = (await import("./in-process.js")).inProcess();
    world = await buildWorld();
    readers = [...world.people, ...world.chats].filter((reader) => FULL || reader.core);
  }, 240_000);
  afterAll(async () => { await world?.close(); }, 30_000);

  // First: a route asked below opens the planted notes as they are, which are no documents, and the helper then keeps
  // them closed for a while.
  it("gives a note's live connection to nobody who may not read it, and no word of it", async () => {
    const { complaints, given } = await noteComplaints(world, everyone());
    expect(complaints).toEqual([]);
    // It is the planted words that were looked for, and somebody was sent each note's.
    expect([...given].sort()).toEqual(["open", "private", "sealed"]);
  }, 240_000);

  /** Somebody who may read is asked only for what they can show; the operator, who holds the most, asks everything. */
  const asks = (reader: Reader, route: string): boolean =>
    FULL || !reader.may || reader.name === "the note's owner" || ROUTES.get(route)!.group === "checked" || route.startsWith("/api/member/");

  it("is answered by the access rules as each kind of reader is described", () => {
    const answers = everyone().map((reader) => [reader.name, ...(["private", "open", "sealed"] as const).filter((name) => world.mayRead(reader, name))]);
    const described = everyone().map((reader) => [reader.name, ...(reader.may ? ["private"] : []), ...(reader.opens ?? (reader.may ? ["open", "sealed"] : []))]);
    expect(answers).toEqual(described);
  });

  it("is listed for each reader as it is judged for them one at a time", async () => {
    const { noteAccess, reachableNotes } = await import("../access.js");
    const { personSlots } = await import("../../../calendar/privacy/readable.js");
    const ids = world.db.prepare("SELECT id FROM human_notes").pluck().all() as string[];
    let listed = 0;
    for (const reader of everyone()) {
      if (!reader.sessionId && !reader.account) continue;
      const employee = world.db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(reader.sessionId ?? "") as string | null;
      const asked = reader.sessionId
        ? { kind: "session" as const, sessionId: reader.sessionId, employee }
        : { kind: "person" as const, slots: personSlots(world.db, reader.account!) };
      const one = ids.flatMap((id) => (noteAccess(world.db, asked, id) === "none" ? [] : [`${id} ${noteAccess(world.db, asked, id)}`]));
      const all = reachableNotes(world.db, asked).map(({ id, access }) => `${id} ${access}`);
      expect(all.sort(), reader.name).toEqual(one.sort());
      listed += all.length;
    }
    expect(listed).toBeGreaterThan(0);
  });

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
      const questions = asked.filter((route) => !(route in NOT_WRITTEN)).flatMap((route) => writes(world, route, FULL))
        .filter((question) => FULL || reader.name === WRITES_EVERYTHING || question.missing)
        // What is written to a chat they may read changes it, as it should: only what names what is kept from them, or nothing.
        .filter((question) => !question.missing || asksForHidden(world, reader, question));
      // One at a time, so that a change names the write that made it. A turn still ending from before would be taken for one.
      await world.idle();
      let held = state(world, reader);
      for (const question of questions) {
        const answer = await ask(world, reader, question);
        const wrong = note(reader, answer);
        if (wrong) complaints.push(wrong);
        // A write that names no chat is checked with the others, at the end.
        if (!question.missing) continue;
        const now = state(world, reader);
        if (now !== held) complaints.push(`${question.method} ${question.route} as ${reader.name} changed the ${changed(held, now)} of a chat kept from them (answered ${answer.reply.status})`);
        held = now;
      }
      if (!reader.sessionId && state(world, reader) !== held) complaints.push(`a write naming no chat, as ${reader.name}, changed what a chat that holds the words has`);
      // A write that signed them out would make every later answer to them empty.
      expect(await stillSees(), `${reader.name} is who they were`).toBe(before);
    }
    expect(complaints).toEqual([]);
  }, LIMIT);

  it("is given by no agent tool to a chat that may not read it", async () => {
    const belts = [
      ...(await import("../../../mcp/server.js")).buildTools({ notesEnabled: true, calendarEnabled: true, memoryEnabled: true }),
      ...(await import("../../../mcp/held-chat-tools.js")).buildHeldChatTools(),
      ...(await import("../../../mcp/board-walk-tools.js")).buildBoardWalkTools(),
      ...(await import("../../../mcp/calendar-run-tools.js")).buildCalendarRunTools(),
    ];
    const remote = (await import("../../../gateway/remote-mcp/profile.js")).buildRemoteMcpTools(true, undefined, true);
    // A tool nobody has said how to call fails here, whichever belt it is on.
    expect([...belts, ...remote].map((tool) => tool.name).filter((name) => !(name in TOOLS))).toEqual([]);
    // So does one on a belt that is not called here: the belts above are picked by hand, and the builders read from the source.
    const called = new Set(belts.map((tool) => tool.name));
    expect((await everyToolBuilt()).filter((name) => !called.has(name))).toEqual([]);
    expect(illFitting(world, belts)).toEqual([]);

    const complaints: string[] = [];
    /** The tools that gave a chat that may read the private note its words: without one, nothing here would have been seen. */
    const gave = new Set<string>();
    /** The chats of the open notes whose words some tool gave to a chat that may read them. */
    const opened = new Set<string>();
    const reading = belts.filter((tool) => READING.has(tool.name));
    const askAbout = async (reader: Reader, about: "read" | "openRead" | "sealedRead"): Promise<void> => {
      for (const seen of await callTools(world, reader, about === "read" ? belts : reading, world.marked[about])) {
        if (reader.may && about === "read" && seen.words.length > 0) gave.add(seen.name);
        if (about !== "read" && seen.words.includes(WORDS[about]!) && !world.hiddenFrom(reader).words.has(WORDS[about]!)) opened.add(about);
        const given = kept(world, reader, seen, /work_item|cron/.test(seen.name));
        if (given.length > 0) complaints.push(`${seen.name} of ${about} as ${reader.name}: was given ${given.join(", ")}`);
      }
    };
    for (const reader of world.chats.filter((one) => FULL || one.core)) {
      for (const about of ["read", "openRead", "sealedRead"] as const) await askAbout(reader, about);
    }
    expect(complaints).toEqual([]);
    // Only these hand an owner's chat the words, so the silence of every other says that much less.
    expect([...gave].sort()).toEqual([...READING].sort());
    expect([...opened].sort()).toEqual(["openRead", "sealedRead"]);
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
      [owner, "POST", "/api/human-notes/:/restore", `/api/human-notes/${ids.note}/restore`],
      [owner, "PUT", "/api/human-notes/:/access", `/api/human-notes/${ids.note}/access`],
      // Taking back what somebody never had answers with the note, and changes nobody's standing.
      [owner, "DELETE", "/api/human-notes/:/people/:", `/api/human-notes/${ids.note}/people/${ids.member}`],
      [owner, "POST", "/api/human-notes/:/copy", `/api/human-notes/${ids.note}/copy`],
    ];
    for (const [reader, method, route, url] of proofs) {
      const reply = await world.ask(method, url, reader.headers, bodyFor(route, marked.copy));
      if (reply.status < 300) { shown.add(route); reached.add(route); }
    }
    // A file is sent as a form, which no other write here is.
    const upload = new FormData();
    upload.set("file", new Blob(["neutral"]), "neutral.txt");
    const added = await world.ask("POST", `/api/human-notes/${ids.note}/files`, owner.headers, upload);
    if (added.status < 300) { shown.add("/api/human-notes/:/files"); reached.add("/api/human-notes/:/files"); }
    // A chat that acts for nobody reads the open note, and a closed department's chat the one opened to it.
    const chat = (name: string): Reader => world.chats.find((reader) => reader.name === name)!;
    for (const [name, about] of [["a cron job's chat", "openRead"], ["a chat of a closed department's agent", "sealedRead"]] as const) {
      const reply = await world.ask("GET", `/api/sessions/${marked[about]}/messages`, chat(name).headers);
      expect(reply.text, `${name} reads ${about}`).toContain(WORDS[about]);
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
    // The files are seen by a watcher, which takes as long as the machine is busy.
    const heard = (event: string): boolean => [...world.heard.values()].some((frames) => frames.some((frame) => frame.includes(`"${event}"`)));
    for (let tries = 0; tries < 200 && !(heard("skills:changed") && heard("engines:updated")); tries++) await new Promise((resolve) => setTimeout(resolve, 50));

    const unproven = [...ROUTES].filter(([route, entry]) => entry.group === "checked" && route !== "/ws" && !shown.has(route)).map(([route]) => route);
    expect(unproven).toEqual([]);
  }, 120_000);

  // A mark has to be there before anybody is told of the words. The recorder writes some of these again once the reply is
  // out, which is all that an answer asked for afterwards can see, so they are listened to while they happen.
  it("is told to nobody who may not read it while a chat that read it hands words on", async () => {
    const owner = world.people[0]!;
    const { markNote } = await import("../../../calendar/__tests__/note-marks-fixture.js");
    const sent = async (method: string, url: string, headers: Record<string, string>, body: unknown): Promise<any> => {
      const reply = await world.ask(method, url, headers, body);
      expect(reply.status, `${method} ${url}: ${reply.text.slice(0, 200)}`).toBeLessThan(300);
      return JSON.parse(reply.text);
    };
    const words = "neutral words";
    const chat = async (): Promise<string> => (await sent("POST", "/api/sessions", owner.headers, { prompt: words, employee: "alice" })).id;
    const read = async (id: string): Promise<string> => (markNote(world.db, id, world.ids.note), id);
    const marked = async (): Promise<Record<string, string>> => {
      const id = await chat();
      await world.idle();
      return world.agent(await read(id));
    };
    const later = (): string => new Date(Date.now() + 3_600_000).toISOString();
    const set = (target: string, by: Record<string, string>): Promise<any> => sent("POST", `/api/sessions/${target}/scheduled-messages`, by, { message: words, sendAt: later() });

    // Each gets ready, then gives what hands the words over, which answers with the chat they went to.
    const ways: Array<[way: string, ready: () => Promise<() => Promise<string>>]> = [
      ["a message (POST /api/sessions/:/message)", async () => {
        const [target, by] = [await chat(), await marked()];
        return async () => (await sent("POST", `/api/sessions/${target}/message`, by, { message: words }), target);
      }],
      ["a message set for later (POST /api/sessions/:/scheduled-messages)", async () => {
        const [target, by] = [await chat(), await marked()];
        return async () => (await set(target, by), target);
      }],
      ["a waiting message rewritten (PATCH /api/scheduled-messages/:)", async () => {
        const [target, sender] = [await chat(), await chat()];
        await world.idle();
        const made = await set(target, world.agent(sender));
        await read(sender);
        return async () => (await sent("PATCH", `/api/scheduled-messages/${made.scheduledMessage.id}`, world.agent(sender), { message: words }), target);
      }],
      ["a spawn (POST /api/sessions)", async () => {
        const by = await marked();
        return async () => (await sent("POST", "/api/sessions", by, { prompt: words, employee: "bob" })).id;
      }],
      // Under a chat that read nothing: with no parent named it is the caller's own, whose mark that hands on as well.
      ["a delegation (POST /api/delegations)", async () => {
        const [parentSessionId, by] = [await chat(), await marked()];
        return async () => (await sent("POST", "/api/delegations", by, { task: words, employee: "bob", parentSessionId })).sessionId;
      }],
    ];
    const listeners = [...world.heard.keys()].map((name) => everyone().find((reader) => reader.name === name)!);
    const complaints: string[] = [];
    for (const [way, ready] of ways) {
      const handOver = await ready();
      await world.idle();
      await world.settle();
      const from = new Map(listeners.map((reader) => [reader.name, world.heard.get(reader.name)!.length]));
      const target = await handOver();
      await world.idle();
      await world.settle();
      const told = (reader: Reader): string[] => world.heard.get(reader.name)!.slice(from.get(reader.name)).filter((frame) => frame.includes(target));
      for (const reader of listeners.filter((one) => !one.may)) {
        const events = [...new Set(told(reader).map((frame) => (JSON.parse(frame) as { event: string }).event))];
        if (events.length > 0) complaints.push(`${way}: ${reader.name} was told ${events.join(", ")} of the chat the words went to`);
      }
      // Somebody was told of it, or the silence of the others says nothing.
      expect(told(owner), `${way}: the note's owner hears of the chat`).not.toEqual([]);
    }
    expect(complaints).toEqual([]);
  }, 120_000);

  // An id of a file that the asker may not attach is answered as an id of nothing.
  it("answers an id a chat may not attach as it answers one that is not there", async () => {
    const reader = world.chats.find((one) => one.name === "a chat of a closed department's agent")!;
    const send = (file: string) => world.ask("POST", "/api/sessions", reader.headers, { prompt: "neutral words", employee: "sealer", attachments: [file] });
    const [kept, none] = [await send(world.ids.belowFile), await send("00000000-0000-4000-8000-000000000000")];
    expect([kept.status, kept.text.replaceAll(world.ids.belowFile, "x")])
      .toEqual([none.status, none.text.replaceAll("00000000-0000-4000-8000-000000000000", "x")]);
  }, 30_000);

  it("opens no socket on a chat that holds it for anybody who may not read it", async () => {
    const sockets = [...ROUTES].filter(([route, entry]) => route.startsWith("/ws/") && entry.group !== "unasked").map(([route]) => route);
    const complaints: string[] = [];
    for (const reader of [...world.people, ...world.chats.filter((one) => FULL || one.core)]) {
      for (const route of sockets) complaints.push(...await socketComplaints(world, reader, route));
    }
    expect(complaints).toEqual([]);
    const owner = world.people[0]!;
    // Each opens for somebody who may read, or that it opens for nobody else says nothing.
    for (const route of sockets) expect((await connect(world, route.replace(":", world.marked.read), owner.headers)).opened, `${route} opens for the owner`).toBe(true);
  }, 120_000);

  // Last, so that it reads what every request and write above set off.
  it("is in no live frame of anybody who may not read it", async () => {
    await world.settle();
    const complaints = everyone().flatMap((reader) => (world.heard.get(reader.name) ?? []).flatMap((frame) => {
      const given = kept(world, reader, found(world, frame, ""));
      const event = (JSON.parse(frame) as { event: string }).event;
      return given.length > 0 ? [`/ws frame ${event} to ${reader.name}: ${given.join(", ")}`] : [];
    }));
    expect([...new Set(complaints)]).toEqual([]);
    expect(world.heard.get("another owner")!.length, "the other owner's socket was listening").toBeGreaterThan(0);
    for (const who of ["the note's owner", "a person the note is shared with"]) {
      expect(found(world, world.heard.get(who)!.join(" "), "").words, `${who} heard the words`).toContain(WORDS.sent);
    }
  });

  // The events about a chat that nothing here sets off, an engine's mostly, are put to the gateway's own filter.
  it("is withheld from another owner's socket under every event that names a chat", async () => {
    const { operatorMessages } = await import("../../../calendar/privacy/feed.js");
    const { personSlots } = await import("../../../calendar/privacy/readable.js");
    const names = Object.values(GATEWAY_EVENTS).filter((event) => /^(session|queue|scheduled-messages):/.test(event));
    expect(names.length).toBeGreaterThan(10);
    const sent = (userId: string, event: string, sessionId: string): string | null => operatorMessages(() => world.db, event, { sessionId, message: WORDS.message })(
      () => ({ kind: "person", slots: personSlots(world.db, userId), owner: true }));
    const given = names.flatMap((event) => MARKED.filter((name) => sent(world.otherOwner, event, world.marked[name]) !== null).map((name) => `${event} of ${name}`));
    expect(given).toEqual([]);
    // The filter answers nothing when it fails, so it has to let the note's owner have each one.
    for (const about of ["read", "openRead", "sealedRead"] as const) {
      expect(names.filter((event) => sent(world.noteOwner, event, world.marked[about]) === null), `of ${about}`).toEqual([]);
    }
  });

  // FR-033: until the operator's account is confirmed every instance owner is the operator, and reads the operator's notes.
  it("is given to another owner while the operator's account is unconfirmed, and to nobody else who was refused it", async () => {
    const confirmed = world.db.prepare("SELECT confirmed_at FROM calendar_operator_account").pluck().get() as string;
    expect(confirmed).toBeTruthy();
    // No route takes a confirmation back, so it is taken back where it is kept, and put back after.
    world.db.prepare("UPDATE calendar_operator_account SET confirmed_at = NULL").run();
    try {
      const complaints: string[] = [];
      const given = new Set<string>();
      const letRead: string[] = [];
      const questions = asked.filter((route) => ROUTES.get(route)!.group === "checked").flatMap((route) => reads(world, route, FULL));
      const askChecked = async (refused: Reader): Promise<void> => {
        // A reader of their own, so that what is kept from them is asked of the access rules as they answer now.
        const reader: Reader = { ...refused, may: world.mayRead(refused, "private") };
        if (reader.may) letRead.push(reader.name);
        const answers = await inTurns(questions, 16, (question) => ask(world, reader, question));
        complaints.push(...answers.flatMap((answer) => complaint(reader, answer) ?? []));
        const read = reader.may ? answers.filter((answer) => answer.reply.status === 200) : [];
        for (const answer of read) for (const word of found(world, answer.reply.text, answer.question.url).words) given.add(word);
      };
      for (const refused of world.people.filter((one) => !one.may)) await askChecked(refused);
      expect(complaints).toEqual([]);
      expect(letRead).toEqual(["another owner"]);
      expect([...given]).toContain(WORDS.reply);
    } finally {
      world.db.prepare("UPDATE calendar_operator_account SET confirmed_at = ?").run(confirmed);
    }
  }, LIMIT);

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
    const names = new RegExp(`(${WORDS.fileName}|${WORDS.givenName})(-\\d+)?\\.txt`, "g");
    const said = [written, ...answered].join("\n").replace(names, "a file").split("\n")
      .flatMap((line) => Object.values(WORDS).filter((word) => line.includes(word)).map((word) => `${word}: ${line.slice(0, 200)}`));
    expect([...new Set(said)]).toEqual([]);
  }, 30_000);

  it("was listened for under every event the gateway sends, or says why one was not", () => {
    const heard = new Set([...world.heard.values()].flat().map((frame) => (JSON.parse(frame) as { event: string }).event));
    expect(Object.values(GATEWAY_EVENTS).filter((event) => !heard.has(event) && !(event in EVENTS_NOT_DRIVEN))).toEqual([]);
    // One that is driven now is taken off the list.
    expect(Object.keys(EVENTS_NOT_DRIVEN).filter((event) => heard.has(event) && !EVENTS_SENT_LATE.includes(event))).toEqual([]);
  });

  // Near the end, as what it sends is sent by those let in, and changes the world. A read says nothing of a route that takes
  // only writes, and the writes above are all sent by people who are refused.
  it("was let past the refusal on every route asked, or says why nobody is", async () => {
    const owner = world.people[0]!;
    const member = world.people.find((reader) => reader.name === "a board member the note is shared with")!;
    // Records that are there, put where the other tests name one that is not: nothing done to them matters now.
    const job = JSON.parse((await world.ask("POST", "/api/cron", owner.headers, { name: "A later job", schedule: "0 3 1 1 *", prompt: "neutral", enabled: false })).text) as { id: string };
    const there: Array<[RegExp, string]> = [
      [/^(\/api(?:\/member)?\/(?:boards|departments))\/x1/, "$1/ops"], [/\/employees\/x1/, "/employees/alice"],
      [/^\/api\/member\/todos\/x1/, `/api/member/todos/${world.ids.todo}`],
      [/^\/api\/member\/chats\/[^/?]+/, `/api/member/chats/${world.marked.heldStarted}`], [/^\/api\/cron\/[^/?]+/, `/api/cron/${job.id}`],
    ];
    const real = (question: Question): Question => ({ ...question, url: there.reduce((url, [from, to]) => url.replace(from, to), question.url), missing: undefined });
    for (const route of asked.filter((one) => !reached.has(one) && !(one in NOT_WRITTEN))) {
      const reader = route.startsWith("/api/member/") ? member : owner;
      for (const question of [...reads(world, route, true), ...writes(world, route, true)]) {
        if (reached.has(route)) break;
        note(reader, await ask(world, reader, real(question)));
      }
    }
    expect(asked.filter((route) => !reached.has(route) && !(route in NOT_REACHED)).sort()).toEqual([]);
    // One that lets somebody in now is taken off the list.
    expect(Object.keys(NOT_REACHED).filter((route) => reached.has(route)).sort()).toEqual([]);
  }, LIMIT);

  // After every other, as it changes who may read: a board member's own chats are read by nobody else, so a chat of
  // theirs that was given the words shows whether it was marked only once the note is theirs to read no longer.
  it("closes to a board member, once the note is no longer shared with them, their chats that were given its words", async () => {
    const member = world.people.find((reader) => reader.name === "a board member the note is shared with")!;
    const held = [world.marked.sharedMemberChat, world.marked.heldGiven, world.marked.heldStarted];
    for (const id of held) expect((await world.ask("GET", `/api/member/chats/${id}`, member.headers)).status).toBeLessThan(300);
    // No route takes a share back yet, so it is taken back where it is kept.
    expect(world.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(world.ids.note, `user:${world.ids.sharedMember}`).changes).toBe(1);
    const unshared: Reader = { ...member, name: "a board member the note was taken back from", may: false };
    expect(world.mayRead(unshared, "private")).toBe(false);
    const questions = [...asked.filter((route) => route.startsWith("/api/member/")).flatMap((route) => reads(world, route, true)),
      ...held.map((id): Question => ({ route: "/api/member/chats/:", method: "GET", url: `/api/member/chats/${id}`, missing: { url: "/api/member/chats/00000000-0000-4000-8000-000000000000" } }))];
    const answers = await inTurns(questions, 16, (question) => ask(world, unshared, question));
    expect(answers.flatMap((answer) => complaint(unshared, answer) ?? [])).toEqual([]);
  }, 60_000);
});
