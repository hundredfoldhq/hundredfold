import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __closeDbForTest, initDb } from "../../shared/db.js";
import { UPLOADS_DIR } from "../../shared/paths.js";
import { chatOfFolder, chatsOfFile, chatsOfPath } from "../file-chats.js";
import { deleteFile, insertFile } from "../file-registry.js";
import { createSession, insertMessage } from "../registry.js";

const media = (...ids: string[]) => ids.map((id) => ({ type: "file" as const, url: `/api/files/${id}`, name: id }));
const chat = (): string => createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` } as never).id;
const given = (): string[] => initDb().prepare("SELECT file_id || ' ' || session_id FROM file_chats ORDER BY 1").pluck().all() as string[];
const reopen = () => { __closeDbForTest(); return initDb(); };

beforeEach(() => { initDb().exec("DELETE FROM file_chats; DELETE FROM messages; DELETE FROM files"); });
afterEach(() => { initDb().exec("DELETE FROM file_chats; DELETE FROM messages; DELETE FROM files"); });

describe("the file_chats table", () => {
  it("is filled once from the messages of a database from before it", () => {
    const [one, two] = [chat(), chat()];
    insertMessage(one, "user", "a", media("f1", "f2"));
    insertMessage(two, "user", "b", media("f1"));
    const insert = initDb().prepare("INSERT INTO messages (id, session_id, role, content, timestamp, media) VALUES (?, ?, 'user', 'x', 1, ?)");
    const odd = ["not json", "[]", "null", "[1, \"/api/files/f9\", null, {\"url\": 4}, {\"url\": \"https://example.test/a.png\"}, {\"url\": \"/api/files/\"}]"];
    initDb().exec("DROP TABLE file_chats; DROP TRIGGER trg_file_chats_media; DELETE FROM meta WHERE key = 'file_chats_filled'");
    odd.forEach((value, index) => insert.run(`odd-${index}`, one, value));
    reopen();
    expect(given()).toEqual([`f1 ${one}`, `f1 ${two}`, `f2 ${one}`].sort());
    initDb().exec("DELETE FROM file_chats");
    reopen();
    expect(given()).toEqual([]);
  });

  it("is written with every message that shows a file, whoever writes the row, and by none that is malformed", () => {
    const one = chat();
    const insert = initDb().prepare("INSERT INTO messages (id, session_id, role, content, timestamp, media) VALUES (?, ?, 'user', 'x', 1, ?)");
    insert.run("m1", one, JSON.stringify(media("f1", "f1", "f2")));
    insert.run("m2", one, "not json");
    insert.run("m3", one, null);
    expect(given()).toEqual([`f1 ${one}`, `f2 ${one}`]);
  });

  it("forgets a file with its record", () => {
    insertFile({ id: "f1", filename: "a.txt", size: 1, mimetype: null, path: null });
    insertMessage(chat(), "user", "a", media("f1"));
    deleteFile("f1");
    expect(given()).toEqual([]);
  });
});

describe("the chats a file is in", () => {
  it("are its upload folder's and those it was given to", () => {
    const at = path.join(UPLOADS_DIR, "2026-01-01", "s1", "a.txt");
    insertFile({ id: "f1", filename: "a.txt", size: 1, mimetype: null, path: at });
    const two = chat();
    insertMessage(two, "user", "a", media("f1"));
    expect(chatsOfFile(initDb(), { id: "f1", path: at })).toEqual(["s1", two]);
    expect(chatsOfPath(initDb(), at)).toEqual(["s1", two]);
    expect(chatsOfPath(initDb(), path.join(path.dirname(at), "unrecorded.txt"))).toEqual(["s1"]);
  });

  it("are found by the folder's own name and by where a linked one leads", () => {
    const at = path.join(UPLOADS_DIR, "2026-01-01", "s1", "a.txt");
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, "a");
    expect([at, fs.realpathSync(at), path.dirname(at)].map((at) => chatOfFolder(at))).toEqual(["s1", "s1", "s1"]);
    expect([null, UPLOADS_DIR, path.join(UPLOADS_DIR, "2026-01-01"), path.join(UPLOADS_DIR, "mine", "s1", "a.txt"), "/etc/hosts"].map((at) => chatOfFolder(at)))
      .toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
