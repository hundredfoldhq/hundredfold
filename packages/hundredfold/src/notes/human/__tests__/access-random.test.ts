import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AccessWorld } from "./access-world.js";

/**
 * Random chats and notes against a plain model of FR-031 (specs/025-notes-canvas/spec.md) written from the spec's words and
 * not from access.ts. A failure names its seed and round: `NOTE_ACCESS_SEED=<seed>` plays the same rounds again.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-random-"));

const ROUNDS = 250;
const NOTES_A_ROUND = 6;
const SEED = Number(process.env.NOTE_ACCESS_SEED ?? Math.floor(Math.random() * 2 ** 31));

/* ── The model ──────────────────────────────────────────────────────────────── */

type Who = "op" | "eve" | "mo";
type Behind = Who | "nobody" | "unrecorded";
type Kind = "app" | "connector" | "own" | "own-on-todo" | "dispatched" | "unattended" | "run" | "unlisted" | "spawned" | "copy";

interface Model {
  kind: Kind;
  id: string;
  behind: Set<Behind>;
  /** The person the app or a connector started it for. */
  startedBy?: Who;
  /** Whose own agent it is. */
  ownAgentOf?: Who;
  closedDepartment: boolean;
  calendar?: Who;
  from?: Model;
  /** The other chat a spawned one was recorded under, `from` being the one that started it. */
  named?: Model;
  /** A copy whose source has been removed since. */
  lost?: boolean;
}

interface Note { id: string; owner: Who; open: boolean; locked: boolean; read: Who[]; edit: Who[]; department: boolean }

type Answer = "none" | "read" | "edit";

const isInstanceOwner = (who: Who): boolean => who !== "mo";

/** The chat and what it comes from, as far as that can still be followed. */
const lineage = (chat: Model): Model[] =>
  chat.lost ? [chat] : [chat, ...[chat.from, chat.named].flatMap((one) => (one ? lineage(one) : []))];

/** The kind a copy's own record shows, which is its source's: a custom app's, and a run's with no run behind it, are of none. */
const unlistedRecord = (chat: Model): boolean =>
  chat.kind === "copy" ? unlistedRecord(chat.from!) : chat.kind === "unlisted" || chat.kind === "run";

/** "Through its person": the middle column of the table, row by row. */
function personOf(chat: Model): Who | undefined {
  // "Scheduler run: nothing", and so is what comes of one; a copy of a source that is gone has nothing through its person.
  if (lineage(chat).some((one) => one.kind === "run" || one.lost)) return undefined;
  if (chat.kind === "copy") return personOf(chat.from!);          // "What its source can"
  if (chat.ownAgentOf !== undefined) return chat.ownAgentOf;      // "What its person can", however it was started
  switch (chat.kind) {
    case "app":
    case "connector": return chat.startedBy;                      // "What that person can"
    case "spawned": return spawnedPerson(chat);
    case "own":
    case "own-on-todo":                                           // only ever an own agent's, answered above
    case "dispatched":                                            // "Nothing"
    case "unattended":
    case "run":
    case "unlisted": return undefined;
  }
}

/** "What its parent can, and nothing if a person's own agent started it outside its department." */
function spawnedPerson(chat: Model): Who | undefined {
  // An own agent's child that is not an own agent was started outside its department.
  if (chat.from!.ownAgentOf !== undefined) return undefined;
  const person = personOf(chat.from!);
  // Recorded under another chat too, it can no more than that one.
  return chat.named && personOf(chat.named) !== person ? undefined : person;
}

const nobodyExcept = (chat: Model, who: Who): boolean => [...chat.behind].every((one) => one === who || one === "nobody");

function personCan(who: Who, note: Note): Answer {
  if (note.owner === who || note.edit.includes(who)) return "edit";
  return note.read.includes(who) ? "read" : "none";
}

function answer(chat: Model, note: Note): Answer {
  const all = lineage(chat);
  if (all.some((one) => one.kind === "unlisted" || (one.lost && unlistedRecord(one)))) return "none";
  if (all.some((one) => one.closedDepartment) && !(note.department && isInstanceOwner(note.owner))) return "none";
  const person = personOf(chat);
  let allowed: Answer = person !== undefined && nobodyExcept(chat, person) ? personCan(person, note) : "none";
  const ownCalendar = all.every((one) => one.calendar === undefined || one.calendar === note.owner);
  if (note.open && isInstanceOwner(note.owner) && ownCalendar && nobodyExcept(chat, note.owner)) allowed = "edit";
  return allowed !== "none" && note.locked ? "read" : allowed;
}

/* ── The same chats, made with the gateway's own functions ──────────────────── */

let w: AccessWorld;
let world: typeof import("./access-world.js");
let access: typeof import("../access.js");
let registry: typeof import("../../../sessions/registry.js");
let requesters: typeof import("../../../calendar/privacy/requesters.js");
let sessionPeople: typeof import("../../../calendar/privacy/session-people.js");
let writes: typeof import("../../../calendar/privacy/people-writes.js");
let marks: typeof import("../../../calendar/privacy/marks.js");
let chatPeople: typeof import("../chat-people.js");
let runs: typeof import("../../../calendar/runs/store.js");

beforeAll(async () => {
  world = await import("./access-world.js");
  w = await world.startAccessWorld();
  await world.ownAgent(w.h, "butler", "mo-desk", w.moSlot);
  access = await import("../access.js");
  registry = await import("../../../sessions/registry.js");
  requesters = await import("../../../calendar/privacy/requesters.js");
  sessionPeople = await import("../../../calendar/privacy/session-people.js");
  writes = await import("../../../calendar/privacy/people-writes.js");
  marks = await import("../../../calendar/privacy/marks.js");
  chatPeople = await import("../chat-people.js");
  runs = await import("../../../calendar/runs/store.js");
}, 120_000);
afterAll(async () => { await w?.h.close(); });

let state = SEED;
/** mulberry32: small, seeded and the same everywhere. */
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const pick = <T,>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
const chance = (p: number): boolean => random() < p;

const slot = (who: Who): string => (who === "op" ? "@operator" : who === "eve" ? w.eve.slot : w.moSlot);
const stored = (behind: Behind): string => (behind === "nobody" || behind === "unrecorded" ? behind : slot(behind));
const listOf = (behind: Iterable<Behind>) => sessionPeople.asNoteBehind([...behind].map(stored));
const WRITERS: ReadonlyArray<readonly Behind[]> = [["nobody"], ["op"], ["op"], ["op"], ["eve"], ["mo"], ["unrecorded"], ["op", "mo"], ["op", "eve"]];
const PEOPLE: readonly Who[] = ["op", "op", "eve", "mo"];

interface Row { source?: string; employee: string; parent?: string; writers: readonly string[] }

function create({ source, employee, parent, writers: by }: Row): string {
  const ref = `random:${random()}`;
  const list = parent ? sessionPeople.joinNoteBehind(by, chatPeople.peopleBehindChat(w.h.db, parent)) : sessionPeople.asNoteBehind(by);
  return registry.createSession({
    engine: "claude", source: source ?? "web", sourceRef: ref, sessionKey: ref, employee,
    people: [...list] as [string], noteBehind: list, ...(parent ? { parentSessionId: parent } : {}),
  } as Parameters<typeof registry.createSession>[0]).id;
}

const actsFor = (id: string, person: Who, source: "started" | "connector" | "dispatch" | "calendar_run", scopeBoard: string | null = null) =>
  requesters.recordRequester(w.h.db, id, { person: slot(person), source, scopeBoard });

const AGENT_OF: Record<string, Who | undefined> = { aide: "op", butler: "mo" };

function model(kind: Kind, id: string, behind: readonly Behind[], employee: string, more: Partial<Model> = {}): Model {
  const own = AGENT_OF[employee];
  return {
    kind, id, ownAgentOf: own, closedDepartment: employee === "sealer",
    // A person's own agent has its person behind every chat it has.
    behind: new Set([...behind, ...(own ? [own] : []), ...(more.from?.behind ?? []), ...(more.named?.behind ?? [])]), ...more,
  };
}

const ordinary = (): string => (chance(0.12) ? "sealer" : "alice");

const ROOTS: Array<(behind: readonly Behind[]) => Model> = [
  (behind) => {
    const employee = ordinary();
    const person = pick(PEOPLE);
    const id = create({ employee, writers: behind.map(stored) });
    actsFor(id, person, "started");
    return model("app", id, behind, employee, { startedBy: person });
  },
  (behind) => {
    const id = create({ source: pick(["slack", "telegram", "discord", "whatsapp"]), employee: "alice", writers: behind.map(stored) });
    actsFor(id, "op", "connector");
    return model("connector", id, behind, "alice", { startedBy: "op" });
  },
  (behind) => {
    const employee = pick(["aide", "aide", "butler"]);
    return model("own", create({ employee, writers: behind.map(stored) }), behind, employee);
  },
  (behind) => {
    const employee = pick(["aide", "butler"]);
    const ref = `todo:ENG-1:${employee}:${random()}`;
    const id = registry.createSession({ engine: "claude", source: "web", sourceRef: ref, sessionKey: ref, employee,
      people: behind.map(stored) as [string], noteBehind: listOf(behind) }).id;
    return model("own-on-todo", id, behind, employee);
  },
  (behind) => {
    const employee = ordinary();
    const id = create({ employee, writers: behind.map(stored) });
    actsFor(id, pick(PEOPLE), "dispatch", "ops");
    return model("dispatched", id, behind, employee);
  },
  (behind) => {
    const id = create({ source: pick(["cron", "hook"]), employee: "alice", writers: behind.map(stored) });
    if (chance(0.3)) actsFor(id, pick(PEOPLE), "started");
    return model("unattended", id, behind, "alice");
  },
  (behind) => {
    const calendar = pick(PEOPLE);
    const id = create({ source: "calendar", employee: "alice", writers: behind.map(stored) });
    actsFor(id, calendar, "calendar_run");
    const run = runs.insertRun(w.h.db, { owner: slot(calendar), trigger: "manual", status: "applied", fingerprint: "f", startedAt: world.AT } as never);
    runs.updateRun(w.h.db, run, { sessionId: id });
    return model("run", id, behind, "alice", { calendar });
  },
  (behind) => {
    const id = create({ source: pick(["app", "held-check", "unheard-of"]), employee: "alice", writers: behind.map(stored) });
    if (chance(0.5)) actsFor(id, pick(PEOPLE), "started");
    return model("unlisted", id, behind, "alice");
  },
];

/** Chats of earlier rounds, any of which a later one may name as its child's parent. */
const earlier: Model[] = [];

/** A child, as the spawn and delegation routes record one: now and then under another chat than the one that starts it. */
function spawn(from: Model, behind: readonly Behind[]): Model {
  const employee = pick(["alice", "alice", "alice", "aide", "butler", "sealer"]);
  const named = earlier.length > 0 && chance(0.3) ? pick(earlier) : undefined;
  const writers = sessionPeople.joinNoteBehind(behind.map(stored), chatPeople.peopleBehindChat(w.h.db, from.id));
  const id = create({ employee, parent: (named ?? from).id, writers });
  sessionPeople.recordNoteStarter(w.h.db, id, from.id);
  requesters.recordRequester(w.h.db, id, requesters.requesterFromCaller(w.h.db, { kind: "session", callerId: from.id }, () => undefined, employee));
  return model("spawned", id, behind, employee, { from, ...(named ? { named } : {}) });
}

/** A copy, as the duplicate route records one. A held chat is not copied. */
function copy(source: Model): Model {
  if (source.ownAgentOf === "mo") return source;
  const by = pick(["op", "op", "eve"] as const);
  registry.updateSession(source.id, { engineSessionId: "thread" });
  const id = registry.duplicateSession(source.id).session.id;
  marks.copyMarks(w.h.db, source.id, id);
  writes.recordCopy(w.h.db, source.id, id, [slot(by)], listOf([by]));
  actsFor(id, by, "started");
  const employee = registry.getSession(source.id)!.employee!;
  const made = model("copy", id, [by], employee, { from: source, closedDepartment: employee === "sealer" });
  // The source is removed now and then: what was behind it stays with the copy.
  if (chance(0.2)) made.lost = registry.deleteSession(source.id);
  return made;
}

function randomChat(): Model {
  let chat = pick(ROOTS)(pick(WRITERS));
  for (let step = Math.floor(random() * 3); step > 0; step--) chat = chance(0.55) ? spawn(chat, pick(WRITERS)) : copy(chat);
  // A heartbeat, a scheduled message or a child's reply lands in it, and it is judged again.
  if (chance(0.3)) {
    const behind = pick(WRITERS);
    writes.recordWriters(w.h.db, chat.id, behind.map(stored), listOf(behind));
    behind.forEach((one) => chat.behind.add(one));
  }
  // A held chat of the member's own agent is nobody else's parent.
  if (chat.ownAgentOf !== "mo") earlier.push(chat);
  return chat;
}

function makeNote(note: Omit<Note, "id">): Note {
  const id = world.makeNote(w.h, {
    owner: slot(note.owner), open: note.open, locked: note.locked, read: note.read.map(slot), edit: note.edit.map(slot),
    departments: note.department ? ["sealed"] : [],
  });
  return { ...note, id };
}

function randomNote(): Note {
  const owner = pick(PEOPLE);
  const others = (["op", "eve", "mo"] as const).filter((who) => who !== owner);
  const read = others.filter(() => chance(0.4));
  const edit = others.filter((who) => !read.includes(who) && chance(0.2));
  return makeNote({ owner, open: chance(0.5), locked: chance(0.15), read, edit, department: chance(0.4) });
}

/** In the table all through, so that a list always has older notes of each owner to give and to leave out. */
function standingNotes(): Note[] {
  const shut = { open: false, locked: false, read: [], edit: [], department: false };
  return ([
    { owner: "op" }, { owner: "op", open: true, department: true },
    { owner: "eve", open: true }, { owner: "eve", read: ["op"] },
    { owner: "mo", open: true, locked: true }, { owner: "mo" },
  ] satisfies Array<Partial<Note>>).map((one) => makeNote({ ...shut, ...one }));
}

/** A round's notes go once compared: a list looks at every note it could give, and a growing table only makes that slow. */
function removeNotes(notes: readonly Note[]): void {
  for (const [table, column] of [["human_note_people", "note_id"], ["human_note_departments", "note_id"], ["human_notes", "id"]]) {
    const remove = w.h.db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`);
    for (const note of notes) remove.run(note.id);
  }
}

const described = (chat: Model): string => lineage(chat)
  .map((one) => `${one.kind}{behind ${[...one.behind].join("+")}${one.startedBy ? `, for ${one.startedBy}` : ""}${one.ownAgentOf ? `, ${one.ownAgentOf}'s agent` : ""}${one.closedDepartment ? ", closed department" : ""}${one.calendar ? `, calendar ${one.calendar}` : ""}}`)
  .join(" from ");

describe("random chats and notes against FR-031", () => {
  it("answers as the model does", () => {
    console.info(`note access rounds: NOTE_ACCESS_SEED=${SEED}`);
    const seen = new Map<Answer, number>();
    const standing = standingNotes();
    for (let round = 0; round < ROUNDS; round++) {
      const chat = randomChat();
      const reader = { kind: "session", sessionId: chat.id, employee: null } as const;
      const made = Array.from({ length: NOTES_A_ROUND }, () => randomNote());
      // A list must give what one question about each note gives, however few notes it looks at.
      const list = access.reachableNotes(w.h.db, reader);
      const listed = new Map(list.map((one) => [one.id, one.access]));
      for (const note of made) {
        const expected = answer(chat, note);
        const said = `seed ${SEED}, round ${round}: ${described(chat)} on ${JSON.stringify(note)}`;
        expect(access.noteAccess(w.h.db, reader, note.id), said).toBe(expected);
        expect(listed.get(note.id) ?? "none", said).toBe(expected);
        seen.set(expected, (seen.get(expected) ?? 0) + 1);
      }
      // The whole list, older notes and all: one too many or one too few is a failure whichever note it is.
      const due = [...standing, ...made].flatMap((note) => {
        const expected = answer(chat, note);
        return expected === "none" ? [] : [`${note.id} ${expected}`];
      });
      expect(list.map((one) => `${one.id} ${one.access}`).sort(), `seed ${SEED}, round ${round}: ${described(chat)}`).toEqual(due.sort());
      removeNotes(made);
    }
    // The rounds reach all three answers, or they prove little.
    for (const one of ["none", "read", "edit"] as const) expect(seen.get(one) ?? 0, one).toBeGreaterThan(ROUNDS / 25);
  }, 60_000);
});
