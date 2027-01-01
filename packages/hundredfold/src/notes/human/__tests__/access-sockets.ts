import WebSocket from "ws";
import * as Y from "yjs";
import { found, kept } from "./access-asking.js";
import { MARKED, NOTES, WORDS, type Reader, type World } from "./access-planted.js";
import { addParagraph, writeStart } from "./live-world.js";
import { connectPage } from "./socket-client.js";

/** The sockets that are about one chat (T070): every `/ws/…/:` the route list asks. The feed's frames are searched by the test. */

/** Whether a socket opened, and what it was sent in its first moments. */
export function connect(world: World, url: string, headers: Record<string, string>): Promise<{ opened: boolean; heard: string[] }> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${world.port}${url}`, { headers, origin: world.base });
    const heard: string[] = [];
    socket.on("message", (data) => heard.push(String(data)));
    socket.on("open", () => setTimeout(() => { socket.close(); resolve({ opened: true, heard }); }, 20));
    socket.on("error", () => resolve({ opened: false, heard }));
  });
}

/** What a reader gets of the socket of each chat kept from them that they would not of a chat that is not there. */
export async function socketComplaints(world: World, reader: Reader, route: string): Promise<string[]> {
  const missing = await connect(world, route.replace(":", "00000000-0000-4000-8000-000000000000"), reader.headers);
  const complaints: string[] = [];
  const hidden = world.hiddenFrom(reader);
  for (const name of MARKED.filter((one) => hidden.chats.has(one))) {
    const answer = await connect(world, route.replace(":", world.marked[name]), reader.headers);
    const given = kept(world, reader, found(world, answer.heard.join(" "), world.marked[name]));
    const what = `${route} of ${name} as ${reader.name}`;
    if (answer.opened !== missing.opened) complaints.push(`${what}: opened ${answer.opened}, unlike for a chat that does not exist`);
    if (given.length > 0) complaints.push(`${what}: was sent ${given.join(", ")}`);
  }
  return complaints;
}

/* ── A note's live connection (T022) ──────────────────────────────────────── */

type Planted = (typeof NOTES)[number];

/** What each planted note's document is given to hold. The purged one has none. */
const BODIES: Partial<Record<Planted, string>> = { private: WORDS.noteBody!, open: WORDS.openBody!, sealed: WORDS.sealedBody! };

/** A real document with the note's words, in place of the planted bytes, which are no document. */
function plantDocument(world: World, noteId: string, words: string): void {
  const doc = new Y.Doc();
  writeStart(doc);
  addParagraph(doc, "planted", words);
  world.db.prepare("INSERT OR REPLACE INTO human_note_docs (note_id, state) VALUES (?, ?)").run(noteId, Buffer.from(Y.encodeStateAsUpdate(doc)));
  world.db.prepare("DELETE FROM human_note_updates WHERE note_id = ?").run(noteId);
}

/** Every byte one reader's connection to one note is sent, asking for the document as a page does. */
async function askNote(world: World, reader: Reader, noteId: string): Promise<{ bytes: string; code: number; let: boolean }> {
  const page = connectPage(`ws://127.0.0.1:${world.port}/ws/human-notes/${noteId}?version=1`, reader.headers, world.base);
  let loaded = false;
  try {
    await page.load();
    loaded = true;
  } catch {
    // Closed before it was asked anything.
  }
  page.close();
  const code = await page.closed;
  return { bytes: page.bytes(), code, let: loaded };
}

/**
 * Whether a person is let onto a note's connection is what the read route answers them, which is asked with the same
 * headers. A chat, and the gateway's own token, are let onto none.
 */
async function isLet(world: World, reader: Reader, noteId: string): Promise<boolean> {
  if (reader.sessionId || reader.headers.authorization) return false;
  return (await world.ask("GET", `/api/human-notes/${noteId}`, reader.headers)).status === 200;
}

export async function noteComplaints(world: World, readers: readonly Reader[]): Promise<{ complaints: string[]; given: Set<string> }> {
  for (const [name, words] of Object.entries(BODIES)) plantDocument(world, world.notes[name as Planted], words);
  const complaints: string[] = [];
  const given = new Set<string>();
  const ids = NOTES.map((name): [string, string] => [name, world.notes[name]]);
  for (const reader of readers) {
    // How this reader is answered for a note that is not there: closed as not theirs or as signed out, or, for a chat of a
    // closed department, refused the upgrade as every socket refuses it.
    const missing = (await askNote(world, reader, "nosuchnote000000")).code;
    if (![4401, 4403, 1006].includes(missing)) complaints.push(`a missing note's connection as ${reader.name}: closed ${missing}`);
    for (const [name, noteId] of ids) {
      const expected = await isLet(world, reader, noteId);
      const answer = await askNote(world, reader, noteId);
      const what = `the ${name} note's connection as ${reader.name}`;
      if (answer.let !== expected) complaints.push(`${what}: let in ${answer.let}, closed ${answer.code}`);
      if (expected && answer.bytes.includes(BODIES[name as Planted]!)) given.add(name);
      if (expected) continue;
      const seen = Object.values(BODIES).filter((words) => answer.bytes.includes(words!));
      if (seen.length > 0 || answer.bytes !== "") complaints.push(`${what}: was sent ${answer.bytes.length} characters ${seen.join(", ")}`);
      if (answer.code !== missing) complaints.push(`${what}: closed ${answer.code}, unlike ${missing} for a note that is not there`);
    }
  }
  return { complaints, given };
}
