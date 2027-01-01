/**
 * The Notes results of a search: agents' notes, and for a person at the app their own and those shared with them (FR-016).
 * Who that is, is asked as every route of a person's notes asks it (`appReader`). Anybody else's search finds no person's
 * note, and finds of agents' notes what it found before there were others. A chat's way to people's notes is `people:`
 * (notes/human/agent.ts).
 */
import type { Reader } from "../calendar/privacy/readable.js";
import { reachableNotes } from "../notes/human/access.js";
import { listedNotes, type ListedNote } from "../notes/human/note-rows.js";
import { inTitle, searchNotes, wantedWords, type NoteHit, type Wanted } from "../notes/human/search.js";
import { initDb } from "../shared/db.js";
import { noteCandidates, searchEntities, textWords } from "./entity-results.js";
import { withoutMarks } from "./match-reason.js";
import type { GlobalSearchResult, ParsedQuery } from "./types.js";

const MARKS = ["<mark>", "</mark>"] as const;

export interface NoteSearchRequest {
  limit: number;
  /** Notes root of agents' notes. */
  home?: string;
  /** Who is asking, as the notes routes have it. */
  reader: Reader;
  operatorName: string;
}

/** A result and when its note last changed, which the two sorts of note are ordered by together. */
interface Dated {
  result: GlobalSearchResult;
  updatedAt: string;
}

function agentNotes(parsed: ParsedQuery, home: string | undefined, whole: boolean): Dated[] {
  const candidates = noteCandidates(home, { whole });
  const changed = new Map(candidates.map((one) => [one.id, one.updatedAt]));
  const { results } = searchEntities("note", candidates, textWords(parsed.freeText), Number.POSITIVE_INFINITY);
  return results.map((result) => ({ result: whole ? { ...result, look: "markdown" } : result, updatedAt: changed.get(result.id)! }));
}

function personResult(note: ListedNote, { snippet, field }: NoteHit): GlobalSearchResult {
  const title = note.title || "Untitled";
  const url = `/notes/people/${note.id}`;
  const subtitle = note.role === "owner" ? "Your note" : `Shared by ${note.owner?.name ?? "somebody else"}`;
  return {
    kind: "note",
    id: note.id,
    title,
    url,
    look: note.hasCanvas ? "canvas" : "page",
    reason: [{ field: field!, snippet: snippet! }],
    preview: { title, subtitle, excerpt: withoutMarks(snippet!), url },
  };
}

/** Asked who may read what as it is answered, of the notes there are now. A deleted note is not a result. */
function peopleNotes(wanted: Wanted, reader: Extract<Reader, { kind: "person" }>, operatorName: string): Dated[] {
  const db = initDb();
  const reached = reachableNotes(db, reader);
  const hits = new Map(searchNotes(db, reached.map((one) => one.id), { wanted, marks: MARKS }).map((hit) => [hit.id, hit]));
  return listedNotes(db, reached.filter((one) => hits.has(one.id)), operatorName)
    .filter((note) => !note.deletedAt)
    .map((note) => ({ result: personResult(note, hits.get(note.id)!), updatedAt: note.updatedAt }));
}

/** Notes with a word in their title first, and the newest first among each. */
function ordered(found: Dated[], wanted: Wanted | null | undefined): GlobalSearchResult[] {
  const titled = new Map(found.map(({ result }) => [result, wanted ? inTitle(wanted, result.title) : false]));
  return [...found]
    .sort((a, b) => Number(titled.get(b.result)) - Number(titled.get(a.result))
      || b.updatedAt.localeCompare(a.updatedAt) || a.result.id.localeCompare(b.result.id))
    .map((one) => one.result);
}

export function searchNoteResults(parsed: ParsedQuery, { limit, home, reader, operatorName }: NoteSearchRequest): { results: GlobalSearchResult[]; total: number } {
  const person = reader.kind === "person" ? reader : undefined;
  const wanted = wantedWords(parsed.freeText);
  const found = [
    ...agentNotes(parsed, home, person !== undefined),
    ...(person && wanted ? peopleNotes(wanted, person, operatorName) : []),
  ];
  // Anybody else is answered as before there were people's notes.
  const results = person ? ordered(found, wanted) : found.map((one) => one.result);
  return { results: results.slice(0, limit), total: found.length };
}
