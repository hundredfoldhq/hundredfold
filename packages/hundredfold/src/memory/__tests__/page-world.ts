/** What the page's tests share: entries with a chosen provenance, projects, and pages read to the end. */
import crypto from "node:crypto";
import { expect } from "vitest";
import type { BoardReply } from "../../accounts/__tests__/board-harness.js";
import type { MemoryWorld } from "./api-world.js";

export interface Listed {
  id: string;
  store: string;
  text: string;
  todoId: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
  project: { ref: string; name: string } | null;
  movedFrom: string | null;
  pinned: boolean;
  version: number;
  strength: number;
}

export type Ask = (method: string, url: string, body?: unknown) => Promise<BoardReply>;

export interface PageWorld {
  w: MemoryWorld;
  /** Write as a person into the store and answer the id. */
  add(store: string, text?: string): Promise<string>;
  /** Set columns of an entry directly: provenance and times a route would not let a test choose. */
  set(id: string, columns: Record<string, unknown>): void;
  project(department: string, slug: string, ...todos: string[]): Promise<{ id: string; ref: string }>;
  /** Every page of a list, in order. */
  all(ask: Ask, query?: string): Promise<{ entries: Listed[]; total: number }>;
}

export function pageWorld(w: MemoryWorld): PageWorld {
  return {
    w,
    async add(store, text = `a fact ${Math.random().toString(36).slice(2, 8)}`) {
      const reply = await w.person("POST", "/api/memory/entries", { store, text });
      expect(reply.status).toBe(201);
      return reply.body.id as string;
    },
    set(id, columns) {
      const names = Object.keys(columns);
      w.h.db.prepare(`UPDATE memory_entries SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(columns), id);
    },
    async project(department, slug, ...todos) {
      const id = `prj_${crypto.randomBytes(6).toString("hex")}`;
      w.h.db.prepare("INSERT INTO projects (id, department, slug, name, name_key, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '@operator', ?, ?)")
        .run(id, department, slug, slug.toUpperCase(), slug, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
      for (const todo of todos) {
        w.h.db.prepare("INSERT OR REPLACE INTO work_item_projects (work_item_id, project_id, added_at) VALUES (?, ?, ?)").run(todo, id, "2026-01-01T00:00:00.000Z");
      }
      return { id, ref: `${department}:${slug}` };
    },
    async all(ask, query = "") {
      const entries: Listed[] = [];
      const asked = new URLSearchParams(query);
      let total = 0;
      for (let page = 0; page < 100; page += 1) {
        const reply = await ask("GET", `/api/memory/entries?${asked}`);
        expect(reply.status, reply.text).toBe(200);
        entries.push(...(reply.body.entries as Listed[]));
        total = reply.body.total as number;
        if (!reply.body.nextCursor) return { entries, total };
        asked.set("cursor", reply.body.nextCursor as string);
      }
      throw new Error("the list never ended");
    },
  };
}

/** A member's asking, on the member routes. */
export function asMember(w: MemoryWorld, member: import("../../accounts/__tests__/board-harness.js").Member): Ask {
  return (method, url, body) => w.h.as(member, method, url.replace("/api/memory/", "/api/member/memory/"), body);
}

/**
 * The oracle for the provenance filters: whatever value is asked, the answer is exactly the entries on which this viewer
 * is shown that value, and `total` counts no other.
 */
export async function filtersShowNoMore(pages: PageWorld, ask: Ask, values: { todos: string[]; sessions: string[]; projects: Array<{ id: string; ref: string }> }) {
  const { entries: every } = await pages.all(ask, "limit=2");
  const expected = async (query: string, wanted: (entry: Listed) => boolean) => {
    const found = await pages.all(ask, `limit=2&${query}`);
    const ids = every.filter(wanted).map((entry) => entry.id).sort();
    expect([query, found.entries.map((entry) => entry.id).sort(), found.total]).toEqual([query, ids, ids.length]);
  };
  for (const todo of values.todos) await expected(`todo=${todo}`, (entry) => entry.todoId === todo);
  for (const session of values.sessions) await expected(`session=${session}`, (entry) => entry.sessionId === session);
  for (const { id, ref } of values.projects) {
    await expected(`project=${encodeURIComponent(ref)}`, (entry) => entry.project?.ref === ref);
    await expected(`project=${id}`, (entry) => entry.project?.ref === ref);
  }
  return every;
}
