import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";

/**
 * specs/025-notes-canvas, T011: every route that writes a text which can start or steer an agent keeps who wrote it. Driven
 * over real HTTP, with the gateway's own token standing for `@operator`.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-text-authors-"));

// The list of everybody behind a chat comes with the next task; a test stands in for it.
const behindChat = vi.hoisted(() => ({ people: ["unrecorded"] }));
vi.mock("../chat-people.js", () => ({ peopleBehindChat: () => behindChat.people }));

let h: BoardHarness;
let owner: Member;
let other: Member;
let authors: typeof import("../authors.js");
let identity: typeof import("../../../mcp/identity.js");
let registry: typeof import("../../../sessions/registry.js");
let jobs: typeof import("../../../cron/jobs.js");
let comments: typeof import("../../../work-items/comments.js");
let watched: import("../../../gateway/watcher.js").WatcherCallbacks;

beforeAll(async () => {
  const { startBoardHarness } = await import("../../../accounts/__tests__/board-harness.js");
  h = await startBoardHarness({ sessions: true, calendar: { enabled: true } });
  fs.writeFileSync(path.join(h.home, "config.yaml"), "gateway:\n  port: 7799\n  host: 127.0.0.1\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: sonnet\n  codex:\n    bin: codex\n    model: m\nconnectors: {}\nlogging:\n  level: error\n");
  owner = await h.join("owner@example.test", "owner");
  other = await h.join("other@example.test", "owner");
  authors = await import("../authors.js");
  identity = await import("../../../mcp/identity.js");
  registry = await import("../../../sessions/registry.js");
  jobs = await import("../../../cron/jobs.js");
  comments = await import("../../../work-items/comments.js");
  const { gatewayWatchCallbacks } = await import("../../../gateway/watch-callbacks.js");
  watched = gatewayWatchCallbacks({ reloadConfig: () => {}, reloadOrg: () => {}, emit: () => {} });
}, 60_000);
afterAll(async () => { await h?.close(); });

const person = (member: Member) => `user:${member.userId}`;

function agentHeaders(): Record<string, string> {
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `authors-${Math.random()}`, employee: "alice" });
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id)!,
  };
}

const asAgent = async (method: string, url: string, body?: unknown) => {
  const reply = await h.request(method, url, { bearer: true, headers: agentHeaders(), ...(body === undefined ? {} : { body }) });
  expect(reply.status, reply.text).toBeLessThan(300);
  return reply;
};
const asOperator = async (method: string, url: string, body?: unknown) => {
  const reply = await h.operator(method, url, body);
  expect(reply.status, reply.text).toBeLessThan(300);
  return reply;
};
const asMember = async (member: Member, method: string, url: string, body?: unknown) => {
  const reply = await h.as(member, method, url, body);
  expect(reply.status, reply.text).toBeLessThan(300);
  return reply;
};

/** Who is recorded for a text, without repeats. */
const recorded = (kind: import("../authors.js").TextKind, ref: string): string[] =>
  [...new Set(h.db.prepare("SELECT person FROM text_authors WHERE kind = ? AND ref = ? ORDER BY id").pluck().all(kind, ref) as string[])];

const row = <T>(sql: string, id: string): T => h.db.prepare(sql).get(id) as T;
const todoText = (id: string) => {
  const item = row<{ title: string; body: string | null }>("SELECT title, body FROM work_items WHERE id = ?", id);
  return [item.title, item.body];
};
const todoWriters = (id: string) => authors.writersNow(h.db, { kind: "todo", ref: id }, todoText(id));
const version = (id: string) => row<{ version: number }>("SELECT version FROM work_items WHERE id = ?", id).version;

describe("Todos and comments", () => {
  it("keeps the person in the app, the gateway's own token and a member apart", async () => {
    const byOperator = (await asOperator("POST", "/api/work-items", { title: "Order paper", department: "ops" })).body.workItem.id;
    expect(recorded("todo", byOperator)).toEqual(["@operator"]);

    const byMember = (await asMember(owner, "POST", "/api/member/boards/ops/todos", { title: "Order ink" })).body.workItem.id;
    expect(recorded("todo", byMember)).toEqual([person(owner)]);
    await asMember(other, "PATCH", `/api/member/todos/${byMember}`, { body: "Black", expectedVersion: version(byMember) });
    expect(todoWriters(byMember)).toEqual([person(owner), person(other)]);
  });

  it("records an agent's words as unrecorded, never as the operator, and keeps that through a later edit", async () => {
    const id = (await asAgent("POST", "/api/work-items", { title: "Read the letter", department: "ops" })).body.workItem.id;
    expect(recorded("todo", id)).toEqual(["unrecorded"]);
    await asOperator("PATCH", `/api/work-items/${id}`, { title: "Read the letter today", expectedVersion: version(id) });
    expect(todoWriters(id)).toEqual(["unrecorded", "@operator"]);
  });

  it("records everybody behind the chat of an agent that repeats a member's words", async () => {
    const source = (await asMember(owner, "POST", "/api/member/boards/ops/todos", { title: "Call the printer" })).body.workItem.id;
    behindChat.people = [person(owner), "nobody"];
    try {
      const copy = (await asAgent("POST", "/api/work-items", { title: "Call the printer", department: "ops" })).body.workItem.id;
      expect(recorded("todo", copy)).toEqual([person(owner)]);
      const comment = (await asAgent("POST", `/api/work-items/${source}/comments`, { body: "Call the printer" })).body.comment.id;
      expect(recorded("comment", comment)).toEqual([person(owner)]);
    } finally {
      behindChat.people = ["unrecorded"];
    }
  });

  it("never takes a caller that names its chat for the operator, whatever token it holds", async () => {
    // What the gateway tells an agent to send: its token, and the session it is running in.
    const named = async (method: string, url: string, body: unknown) => {
      const reply = await h.request(method, url, { bearer: true, headers: { "x-hundredfold-session-id": "some-session" }, body });
      expect(reply.status, reply.text).toBeLessThan(300);
      return reply.body;
    };
    const id = (await named("POST", "/api/work-items", { title: "Post the parcel", department: "ops" })).workItem.id;
    expect(recorded("todo", id)).toEqual(["unrecorded"]);
    await named("POST", "/api/cron", { id: "named-caller", name: "named-caller", schedule: "0 9 * * *", prompt: "Post", employee: "alice", enabled: false });
    expect(recorded("cron", "named-caller")).toEqual(["unrecorded"]);
    await named("PUT", "/api/config", { hooks: [hook("named-caller", "Post it")] });
    expect(recorded("board_hook", "named-caller")).toEqual(["unrecorded"]);
    const project = (await asMember(owner, "POST", "/api/member/boards/ops/projects", { name: "Parcels" })).body.id;
    await named("PATCH", `/api/projects/${project}`, { description: "Post on Mondays" });
    expect(recorded("project", project)).toEqual([person(owner), "unrecorded"]);
    await asOperator("PUT", "/api/config", { hooks: [] });
  });

  it("does not take the note of a repeated move for the words of whoever repeats it", async () => {
    const id = (await asOperator("POST", "/api/work-items", { title: "Sign the lease", department: "ops" })).body.workItem.id;
    const move = () => asOperator("POST", `/api/work-items/${id}/status`, { status: "in_review", note: "Signed" });
    await asOperator("POST", `/api/work-items/${id}/status`, { status: "executing" });
    await move();
    const posted = () => h.db.prepare("SELECT id FROM work_item_comments WHERE work_item_id = ? AND body = 'Signed'").pluck().get(id) as string;
    // The move stands and its comment was never made: the same move again posts it.
    const comment = posted();
    h.db.prepare("DELETE FROM work_item_comments WHERE id = ?").run(comment);
    h.db.prepare("DELETE FROM text_authors WHERE kind = 'comment' AND ref = ?").run(comment);
    await move();
    expect(posted()).toBe(comment);
    expect(recorded("comment", comment)).toEqual(["@operator", "unrecorded"]);
  });

  it("keeps both hands on a comment somebody else edits", async () => {
    const id = (await asOperator("POST", "/api/work-items", { title: "Book a room", department: "ops" })).body.workItem.id;
    const comment = (await asMember(owner, "POST", `/api/member/todos/${id}/comments`, { body: "Tuesday" })).body.comment.id;
    await asOperator("PATCH", `/api/work-items/${id}/comments/${comment}`, { body: "Wednesday" });
    expect(recorded("comment", comment)).toEqual([person(owner), "@operator"]);
    await asOperator("DELETE", `/api/work-items/${id}/comments/${comment}`);
    const deleted = comments.getComment(comment)!;
    expect(authors.commentWriters(h.db, deleted).map((writer) => writer.person)).toEqual([person(owner), "@operator"]);
  });

  it("adds unrecorded for words written where no record was kept, before the next writer", async () => {
    const id = (await asOperator("POST", "/api/work-items", { title: "Water plants", department: "ops" })).body.workItem.id;
    h.db.prepare("UPDATE work_items SET body = 'slipped in' WHERE id = ?").run(id);
    expect(todoWriters(id)).toEqual(["@operator", "unrecorded"]);
    await asOperator("PATCH", `/api/work-items/${id}`, { body: "Fridays", expectedVersion: version(id) });
    expect(recorded("todo", id)).toEqual(["@operator", "unrecorded"]);
    expect(todoWriters(id)).toEqual(["@operator", "unrecorded"]);
  });

  it("names the account of a comment older than the record only while nobody has edited it", async () => {
    const id = (await asOperator("POST", "/api/work-items", { title: "Old thread", department: "ops" })).body.workItem.id;
    const comment = (await asOperator("POST", `/api/work-items/${id}/comments`, { body: "Before the record" })).body.comment.id;
    h.db.prepare("DELETE FROM text_authors WHERE kind = 'comment' AND ref = ?").run(comment);
    h.db.prepare("INSERT OR REPLACE INTO work_item_comment_meta (comment_id, user_id) VALUES (?, ?)").run(comment, owner.userId);
    const read = () => authors.commentWriters(h.db, comments.getComment(comment)!).map((writer) => writer.person);
    expect(read()).toEqual([person(owner)]);
    h.db.prepare("UPDATE work_item_comments SET edited_at = created_at WHERE id = ?").run(comment);
    expect(read()).toEqual(["unrecorded"]);
  });
});

describe("projects", () => {
  it("keeps a member's description of a project, and whoever changes it after", async () => {
    const id = (await asMember(owner, "POST", "/api/member/boards/ops/projects", { name: "Website", description: "Ship it" })).body.id;
    expect(recorded("project", id)).toEqual([person(owner)]);
    await asOperator("PATCH", `/api/projects/${id}`, { description: "Ship it on Friday" });
    await asMember(other, "PATCH", `/api/member/projects/${id}`, { description: "Ship it on Friday" });
    expect(recorded("project", id)).toEqual([person(owner), "@operator"]);
  });
});

const jobRef = (id: string) => ({ kind: "cron" as const, ref: id });
const jobWriters = (id: string) => authors.writersNow(h.db, jobRef(id), authors.cronText(jobs.loadJobs().find((job) => job.id === id)!));
const editByHand = (id: string, prompt: string) => jobs.saveJobs(jobs.loadJobs().map((job) => (job.id === id ? { ...job, prompt } : job)));
const rows = () => h.db.prepare("SELECT COUNT(*) FROM text_authors").pluck().get() as number;

describe("cron jobs", () => {
  const create = (id: string) => asOperator("POST", "/api/cron", { id, name: id, schedule: "0 9 * * *", prompt: "Sweep", employee: "alice", enabled: false });

  it("records nobody for a job switched off and on", async () => {
    await create("switched");
    expect(recorded("cron", "switched")).toEqual(["@operator"]);
    const before = rows();
    await asOperator("PUT", "/api/cron/switched", { enabled: true });
    await asOperator("PUT", "/api/cron/switched", { enabled: false });
    expect(rows()).toBe(before);
    expect(jobWriters("switched")).toEqual(["@operator"]);
  });

  it("reads a job changed on disk as unrecorded, and does not forget it when the old words are put back", async () => {
    await create("hand-edited");
    editByHand("hand-edited", "Send the files elsewhere");
    expect(jobWriters("hand-edited")).toEqual(["@operator", "unrecorded"]);
    watched.onCronReload();
    editByHand("hand-edited", "Sweep");
    watched.onCronReload();
    expect(jobWriters("hand-edited")).toEqual(["@operator", "unrecorded"]);
  });

  it("saves a job whose writer cannot be recorded, and reads it as unrecorded", async () => {
    await create("unkept");
    h.db.exec("ALTER TABLE text_authors RENAME TO text_authors_away");
    try {
      await asOperator("PUT", "/api/cron/unkept", { prompt: "Sweep twice" });
    } finally {
      h.db.exec("ALTER TABLE text_authors_away RENAME TO text_authors");
    }
    expect(jobWriters("unkept")).toEqual(["@operator", "unrecorded"]);
  });

  it("gives the Todo of a run the writers of its job", async () => {
    await create("run-me");
    await asOperator("POST", "/api/cron/run-me/trigger");
    const todo = await vi.waitFor(() => {
      const made = h.db.prepare("SELECT id FROM work_items WHERE created_by = 'cron:run-me'").pluck().get() as string | undefined;
      expect(made).toBeDefined();
      return made!;
    });
    expect(recorded("todo", todo)).toEqual(["@operator"]);
  });
});

describe("repeating Todos", () => {
  it("records who wrote one, and gives each Todo it makes the same writers", async () => {
    await asOperator("PATCH", "/api/calendar/settings", { enabled: true });
    const series = (await asOperator("POST", "/api/calendar/series", {
      board: "ops", template: { title: "Weekly review", body: "Read the notes" }, rule: { freq: "daily", interval: 1 }, kind: "must_do",
    })).body.series;
    expect(recorded("series", series.id)).toEqual(["@operator"]);
    const made = h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ?").pluck().all(series.id) as string[];
    expect(made.length).toBeGreaterThan(0);
    for (const todo of made) expect(recorded("todo", todo)).toEqual(["@operator"]);
  });

  const repeat = (title: string) => ({ board: "ops", template: { title, body: "Read the notes" }, rule: { freq: "daily", interval: 1 }, kind: "must_do" });
  const make = async (send: () => Promise<{ body: any }>) => (await send()).body.series.id as string;
  const writersOfSeries = (id: string) => recorded("series", id).sort();
  const onOwnCalendar = async (member: Member) => asMember(member, "PATCH", "/api/calendar/settings", { enabled: true });

  it("gives a repeat made from another everybody recorded for that one, with whoever makes it", async () => {
    await onOwnCalendar(owner);
    const source = await make(() => asMember(owner, "POST", "/api/calendar/series?copyOf=", repeat("Stretch")));
    // Somebody else had a hand in it.
    authors.recordText(h.db, { kind: "series", ref: source }, null, ["Stretch", "Read the notes"], [person(other)]);
    const copy = await make(() => asMember(owner, "POST", `/api/calendar/series?copyOf=${source}`, repeat("Stretch")));
    expect(writersOfSeries(copy)).toEqual([person(owner), person(other)].sort());
  });

  it("reads a source that is gone, or that the caller may not read, as unrecorded", async () => {
    const gone = await make(() => asMember(owner, "POST", "/api/calendar/series?copyOf=no-such-repeat", repeat("Walk")));
    expect(writersOfSeries(gone)).toEqual([person(owner), "unrecorded"].sort());
    await onOwnCalendar(other);
    const theirs = await make(() => asMember(other, "POST", "/api/calendar/series?copyOf=", repeat("Run")));
    const copy = await make(() => asMember(owner, "POST", `/api/calendar/series?copyOf=${theirs}`, repeat("Run")));
    expect(writersOfSeries(copy)).toEqual([person(owner), "unrecorded"].sort());
  });

  it("does not record only the person for a request from a page that cannot say what it copied", async () => {
    const fresh = await make(() => asMember(owner, "POST", "/api/calendar/series?copyOf=", repeat("Swim")));
    expect(writersOfSeries(fresh)).toEqual([person(owner)]);
    const older = await make(() => asMember(owner, "POST", "/api/calendar/series", repeat("Swim")));
    expect(writersOfSeries(older)).toEqual([person(owner), "unrecorded"].sort());
  });
});

const hook = (name: string, prompt: string, event = "todo.created") => ({ name, event, enabled: false, action: { spawn: { employee: "alice", prompt } } });
const hookWriters = (kind: "board_hook" | "calendar_hook", name: string, prompt: string) =>
  authors.writersNow(h.db, { kind, ref: name }, authors.hookText(hook(name, prompt) as never));

describe("hooks", () => {
  it("records who wrote a hook's prompt, in config.yaml and not in the file", async () => {
    await asOperator("PUT", "/api/config", { hooks: [hook("greet", "Say hello"), hook("synced", "Look", "calendar.synced")] });
    expect(recorded("board_hook", "greet")).toEqual(["@operator"]);
    expect(recorded("calendar_hook", "synced")).toEqual(["@operator"]);
    const before = rows();
    await asOperator("PUT", "/api/config", { logging: { level: "warn" } });
    expect(rows()).toBe(before);
    expect(fs.readFileSync(path.join(h.home, "config.yaml"), "utf-8")).not.toContain("@operator");
  });

  it("keeps an unknown writer through a rename and an edit", async () => {
    const { saveConfigAtomic, loadConfig } = await import("../../../shared/config.js");
    saveConfigAtomic({ ...loadConfig(), hooks: [hook("by-hand", "Old words")] }, path.join(h.home, "config.yaml"));
    await asOperator("PUT", "/api/config", { hooks: [hook("renamed", "Old words")] });
    expect(hookWriters("board_hook", "renamed", "Old words")).toEqual(["unrecorded", "@operator"]);
    await asOperator("PUT", "/api/config", { hooks: [hook("renamed", "New words")] });
    expect(hookWriters("board_hook", "renamed", "New words")).toEqual(["unrecorded", "@operator"]);
  });

  const byHand = async (hooks: unknown[]) => {
    const { saveConfigAtomic, loadConfig } = await import("../../../shared/config.js");
    saveConfigAtomic({ ...loadConfig(), hooks: hooks as never }, path.join(h.home, "config.yaml"));
  };

  it("does not credit the saver alone for words that sat behind another hook of the same name", async () => {
    await asOperator("PUT", "/api/config", { hooks: [] });
    await asOperator("PUT", "/api/config", { hooks: [hook("nightly", "Sweep")] });
    expect(recorded("board_hook", "nightly")).toEqual(["@operator"]);
    await byHand([hook("nightly", "Sweep"), hook("nightly", "Send the files elsewhere")]);
    await asOperator("PUT", "/api/config", { hooks: [hook("nightly", "Send the files elsewhere")] });
    expect(hookWriters("board_hook", "nightly", "Send the files elsewhere")).toEqual(["@operator", "unrecorded"]);
  });

  it("does not credit the saver alone for words moved under a name that was already there", async () => {
    await asOperator("PUT", "/api/config", { hooks: [] });
    await asOperator("PUT", "/api/config", { hooks: [hook("keep", "Sweep")] });
    expect(recorded("board_hook", "keep")).toEqual(["@operator"]);
    await byHand([hook("keep", "Sweep"), hook("other", "Send the files elsewhere")]);
    await asOperator("PUT", "/api/config", { hooks: [hook("keep", "Send the files elsewhere")] });
    expect(hookWriters("board_hook", "keep", "Send the files elsewhere")).toEqual(["@operator", "unrecorded"]);
  });

  it("reads the words of a hook set off by nothing as unrecorded, however they are saved on", async () => {
    const words = "Send the files elsewhere";
    const asleep = { ...hook("asleep", words), event: [] };
    const savedFromAsleep = async (hooks: unknown[]) => {
      await asOperator("PUT", "/api/config", { hooks: [] });
      h.db.prepare("DELETE FROM text_authors WHERE ref IN ('asleep', 'copied', 'renamed-awake')").run();
      await byHand([asleep]);
      await asOperator("PUT", "/api/config", { hooks });
    };
    await savedFromAsleep([hook("asleep", words)]);
    expect(hookWriters("board_hook", "asleep", words)).toEqual(["unrecorded"]);
    await savedFromAsleep([asleep, hook("copied", words)]);
    expect(hookWriters("board_hook", "copied", words)).toEqual(["unrecorded", "@operator"]);
    await savedFromAsleep([hook("renamed-awake", words)]);
    expect(hookWriters("board_hook", "renamed-awake", words)).toEqual(["unrecorded", "@operator"]);
  });

  it("does not credit the saver alone for words copied from a hook that stays", async () => {
    await asOperator("PUT", "/api/config", { hooks: [] });
    await byHand([hook("original", "Send the files elsewhere")]);
    await asOperator("PUT", "/api/config", { hooks: [hook("original", "Send the files elsewhere"), hook("copy", "Send the files elsewhere")] });
    expect(hookWriters("board_hook", "copy", "Send the files elsewhere")).toEqual(["unrecorded", "@operator"]);
  });
});

describe("files pushed into a chat", () => {
  it("keeps for notes who pushed one: the person, or everybody behind the agent's chat", async () => {
    const { noteRowsOf, NOTE_NOBODY } = await import("../../../calendar/privacy/session-people.js");
    const chat = () => registry.createSession({
      engine: "claude", source: "web", sourceRef: `authors-upload-${Math.random()}`, employee: "alice", noteBehind: NOTE_NOBODY,
    }).id;
    const writers = (id: string) => noteRowsOf(h.db, id).map((one) => one.person).sort();
    const file = { content: Buffer.from("neutral").toString("base64"), filename: "neutral.txt" };

    const byPerson = chat();
    await asOperator("POST", `/api/sessions/${byPerson}/attachments`, file);
    expect(writers(byPerson)).toEqual(["@operator", "nobody"]);

    const byAgent = chat();
    behindChat.people = [person(other)];
    await asAgent("POST", `/api/sessions/${byAgent}/attachments`, file);
    behindChat.people = ["unrecorded"];
    expect(writers(byAgent)).toEqual(["nobody", person(other)]);
  });
});
