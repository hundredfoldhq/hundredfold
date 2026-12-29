import { as, call, context, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import { grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * FR-018 for managed files named by id: a spawn, a message and a delegation hand the receiving
 * session the file, so a scoped caller may name only a file a session of its department holds.
 * The operator and unscoped sessions are unchanged.
 */

let registry: typeof import("../../sessions/registry.js");
let workItems: Awaited<ReturnType<typeof startScopedHarness>>["workItems"];
let dev: string;
let qa: string;
let eng: string;
let other: string;
let run: MockInstance<(opts: unknown) => unknown>;

beforeAll(async () => {
  ({ workItems } = await startScopedHarness());
  registry = await import("../../sessions/registry.js");
  // A scoped session's turn starts only on a real engine's name, which the harness stub does not carry.
  const engine = context.sessionManager.getEngine("claude")!;
  Object.assign(engine, { name: "claude" });
  run = vi.spyOn(engine, "run") as never;
  dev = (await sessionOf("side-dev")).id;
  qa = (await sessionOf("side-qa")).id;
  eng = (await sessionOf("eng-dev")).id;
  other = (await sessionOf("other-dev")).id;
});

const content = Buffer.from("notes").toString("base64");

/** An operator upload that no message carries. */
async function uploaded(): Promise<string> {
  const made = await call("POST", "/api/files", { filename: "upload.txt", content });
  expect(made.status).toBe(201);
  return made.body.id;
}

/** A file `session` published to its own chat. */
async function published(session: string): Promise<string> {
  const made = await as(session)("POST", `/api/sessions/${session}/attachments`, { filename: "own.txt", content });
  expect(made.status).toBe(201);
  return made.body.id;
}

/** Whether a message of `session` carries the file. */
const carries = (session: string, file: string) =>
  registry.getMessages(session).some((message) => message.media?.some((media) => media.url === `/api/files/${file}`));

type Sent = { id?: string; sessionId?: string; queueItemId?: string };

/**
 * Whether the send handed the file over: on the new session's first message, or to the engine turn of a
 * message (an agent's send is stored as a relay with no media, so its turn's paths are what reaches the receiver).
 */
async function handedOver(name: string, sent: Sent, file: string): Promise<boolean> {
  if (name !== "message") return carries((name === "spawn" ? sent.id : sent.sessionId)!, file);
  const { resolveAttachmentPaths } = await import("../web-session-dispatch.js");
  const [path] = resolveAttachmentPaths([file]);
  await vi.waitFor(() => expect(run.mock.calls.flatMap(([opts]) => (opts as { attachments?: string[] }).attachments ?? [])).toContain(path));
  return true;
}

type Caller = typeof call;
const ROUTES = [
  { name: "spawn", ok: 201, send: (caller: Caller, attachments: string[]) => caller("POST", "/api/sessions", { employee: "side-qa", prompt: "go", attachments }) },
  { name: "message", ok: 200, send: (caller: Caller, attachments: string[]) => caller("POST", `/api/sessions/${qa}/message`, { message: "look", attachments }) },
  { name: "delegation", ok: 201, send: (caller: Caller, attachments: string[]) => caller("POST", "/api/delegations", { employee: "side-qa", task: "do it", title: "do it", attachments }) },
];

const counts = () => [registry.listSessions({}).length, workItems.listWorkItems({}).length, registry.getMessages(qa).length];

describe.each(ROUTES)("$name with attachments from a scoped session", ({ name, ok, send }) => {
  it.each([
    ["an upload no session holds", uploaded],
    ["a file an open department's session published", () => published(eng)],
    ["a file another scoped department's session published", () => published(other)],
    ["an id that names no file", async () => "0b5a0c2e-0000-4000-8000-000000000000"],
  ])("refuses %s, and does nothing", async (_what, make) => {
    const file = await make();
    const own = await published(dev);
    const before = counts();
    const refused = await send(as(dev), [own, file]);
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: "One or more managed attachments could not be resolved", unresolvedAttachments: [file] });
    expect(counts()).toEqual(before);
  });

  it("takes the caller's own upload", async () => {
    const file = await published(dev);
    const sent = await send(as(dev), [file]);
    expect(sent.status).toBe(ok);
    expect(await handedOver(name, sent.body, file)).toBe(true);
  });

  it("takes a file the operator attached to a session of the department", async () => {
    const file = await uploaded();
    expect((await call("POST", `/api/sessions/${dev}/message`, { message: "here", attachments: [file] })).status).toBe(200);
    expect((await send(as(dev), [file])).status).toBe(ok);
  });

  it("is unchanged for the operator and an unscoped session", async () => {
    const file = await published(other);
    for (const caller of [call, as(eng)]) {
      const sent = await send(caller, [file]);
      expect(sent.status).toBe(ok);
      expect(await handedOver(name, sent.body, file)).toBe(true);
    }
  });
});

describe("what else a department holds", () => {
  const spawn = (caller: Caller, attachments: string[]) => ROUTES[0].send(caller, attachments);

  it("takes a picture the caller's own tool call returned", async () => {
    const { storeToolImages } = await import("../tool-image-store.js");
    const [image] = storeToolImages(dev, [{ mimeType: "image/png", data: content }]);
    const file = image.url.split("/").pop()!;
    expect((await spawn(as(dev), [file])).status).toBe(201);
    const [theirs] = storeToolImages(other, [{ mimeType: "image/png", data: content }]);
    expect((await spawn(as(dev), [theirs.url.split("/").pop()!])).status).toBe(400);
  });

  it("holds a reply to a requester outside the department to the same files", async () => {
    const child = (await sessionOf("side-dev", { parentSessionId: eng })).id;
    const reply = (attachments: string[]) => as(child)("POST", `/api/sessions/${eng}/message`, { message: "done", attachments });
    expect((await reply([await published(other)])).status).toBe(400);
    expect((await reply([await published(child)])).status).toBe(200);
  });

  it("leaves a long message as long as the route allows", async () => {
    const sent = await as(dev)("POST", `/api/sessions/${qa}/message`, { message: "x".repeat(5 * 1024 * 1024) });
    expect(sent.status).toBe(200);
  });

  it("does not take a file from a session of the department that the caller may not read", async () => {
    const closed = (await sessionOf("side-qa")).id;
    const file = await published(closed);
    const db = (await import("../../shared/db.js")).initDb();
    // The session has received a private board's content, and only side-qa is lent that board.
    makePrivate(db, "household");
    grantEmployee(db, "household", "side-qa");
    markSession(db, closed, "household");
    expect((await spawn(as(dev), [file])).status).toBe(400);
    expect((await spawn(as(qa), [file])).status).toBe(201);
  });
});
