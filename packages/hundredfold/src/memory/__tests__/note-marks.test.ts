import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearNotes, makeNote, markNote } from "../../calendar/__tests__/note-marks-fixture.js";
import type { MemoryWorld } from "./api-world.js";

/**
 * A chat that has read a person's note saves nothing to memory: a note has no store of its own, and every store has readers
 * who may not read it (specs/025-notes-canvas, FR-032). It still recalls, and other chats write as they did.
 */

let w: MemoryWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => { w.reset(); clearNotes(w.h.db); });

const entries = () => w.h.db.prepare("SELECT text, version, archived_at AS archived FROM memory_entries ORDER BY id").all();

describe("a chat that has read a note", () => {
  it("is refused every save, and recalls as before", async () => {
    const chat = w.session("support-agent");
    const id = await w.write(chat.id, "the harbour opens at nine");
    markNote(w.h.db, chat.id, makeNote(w.h.db));
    const before = entries();

    const saves: Array<[string, string, unknown]> = [
      ["POST", "/api/memory/entries", { text: "words from the note" }],
      ["POST", "/api/memory/entries", { text: "words from the note", store: "company" }],
      ["PATCH", `/api/memory/entries/${id}`, { text: "words from the note", version: 1 }],
      ["POST", `/api/memory/entries/${id}/archive`, { version: 1 }],
    ];
    for (const [method, url, body] of saves) {
      const reply = await w.as(chat.id, method, url, body);
      expect({ url, status: reply.status, code: reply.body.code }).toEqual({ url, status: 403, code: "private_mark" });
    }
    expect(entries()).toEqual(before);
    // No line in Activity either, which a store's readers would see.
    expect(w.refusals()).toEqual([]);

    const recalled = await w.as(chat.id, "POST", "/api/memory/recall", { query: "harbour" });
    expect(recalled.status, recalled.text).toBe(200);
    expect(recalled.body.entries.map((entry: { id: string }) => entry.id)).toEqual([id]);
    expect((await w.as(chat.id, "GET", `/api/memory/entries/${id}`)).status).toBe(200);
  });

  it("gives an entry's source by the note's rules", async () => {
    const chat = w.session("support-agent");
    const child = w.session("support-agent", { parentSessionId: chat.id });
    const id = await w.write(chat.id, "the harbour opens at nine");
    w.h.db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run("words from the note", chat.id);
    const told = async () => (await w.as(child.id, "GET", `/api/memory/entries/${id}`)).body.entry;
    expect(await told()).toMatchObject({ sessionId: chat.id, sessionTitle: "words from the note" });
    markNote(w.h.db, chat.id, makeNote(w.h.db, { owner: "user:somebody-else" }));
    expect(await told()).toMatchObject({ sessionId: null, sessionTitle: null });
  });

  it("closes no other chat's memory", async () => {
    const marked = w.session("support-agent");
    markNote(w.h.db, marked.id, makeNote(w.h.db));
    await w.write(w.session("support-agent").id, "a fact of another chat");
    expect(entries()).toHaveLength(1);
  });
});
