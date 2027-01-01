import type { Reader, Visibility } from "../calendar/privacy/readable.js";
import { calendarOn } from "../shared/calendar-config.js";
import { memoryOn } from "../shared/memory-config.js";
import { notesOn } from "../shared/notes-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { workGrantsOn } from "../work-grants/config.js";
import {
  cronCandidates,
  employeeCandidates,
  pageCandidates,
  searchEntities,
  searchSessions,
  skillCandidates,
  textWords,
} from "./entity-results.js";
import { searchNoteResults } from "./note-results.js";
import { parseSearchQuery } from "./query-grammar.js";
import { searchTodos } from "./todo-results.js";
import { SEARCH_KINDS, type GlobalSearchResponse, type GlobalSearchResult, type ParsedQuery, type SearchKind } from "./types.js";
import { buildSearchVocabulary } from "./vocabulary.js";

/**
 * One query in, ranked cross-entity results out. Kinds are searched
 * independently and concatenated in `SEARCH_KINDS` order — deliberately not
 * interleaved by score, because a stable list is what ⌘K muscle memory needs.
 */

export interface GlobalSearchRequest {
  query: string;
  /** Restrict to one kind. The Todos search box enters with `scope=todos`. */
  scope?: SearchKind;
  literal?: boolean;
  /** Per-kind cap, not a total. */
  limit: number;
  config: HundredfoldConfig;
  /** Notes root; the gateway's test-injectable home when it has one. */
  home?: string;
  /** What the private boards let the searcher see. */
  visibility: Visibility;
  /** Who is asking as the notes routes have it: nobody, unless it is a person at the app. Absent, nobody. */
  noteReader?: Reader;
  /** Whose persona the searcher may read; absent, everybody's. */
  mayReadPersona?: (employee: string) => boolean;
  /** Whether a board member's own employees are found: by a person in the app, never by a session. */
  showsMemberEmployees?: boolean;
}

export type GlobalSearchOutcome =
  | { ok: true; value: GlobalSearchResponse }
  | { ok: false; error: string };

interface KindResults {
  results: GlobalSearchResult[];
  total: number;
}

function noteResults(parsed: ParsedQuery, { limit, home, noteReader, config }: GlobalSearchRequest): KindResults {
  const reader = noteReader ?? { kind: "nobody" };
  return searchNoteResults(parsed, { limit, home, reader, operatorName: config.portal?.operatorName ?? "Operator" });
}

function resultsForKind(kind: SearchKind, parsed: ParsedQuery, request: GlobalSearchRequest): KindResults {
  const { limit, config } = request;
  const words = textWords(parsed.freeText);
  if (kind === "todo") return searchTodos(parsed, limit, request.visibility);
  if (kind === "session") return searchSessions(parsed, limit, request.visibility);
  if (kind === "note") return noteResults(parsed, request);
  if (kind === "employee") return searchEntities(kind, employeeCandidates(config, request.mayReadPersona, request.showsMemberEmployees === true), words, limit);
  if (kind === "cron") return searchEntities(kind, cronCandidates(), words, limit);
  if (kind === "skill") return searchEntities(kind, skillCandidates(), words, limit);
  // The Memory page is a person's: a session's search does not offer it.
  const memory = request.visibility.reader.kind === "person" && memoryOn(config);
  return searchEntities(kind, pageCandidates(notesOn(config), calendarOn(config), { work: workGrantsOn(config), memory }), words, limit);
}

/** Notes are a gated feature; when it is off the kind does not exist, exactly as
 *  `GET /api/notes` 404s rather than returning an empty list. */
function kindsFor(request: GlobalSearchRequest): SearchKind[] {
  const enabled = SEARCH_KINDS.filter((kind) => kind !== "note" || notesOn(request.config));
  return request.scope ? enabled.filter((kind) => kind === request.scope) : enabled;
}

export function runGlobalSearch(request: GlobalSearchRequest): GlobalSearchOutcome {
  const parsed = parseSearchQuery(request.query, buildSearchVocabulary(request.config), { literal: request.literal });
  if (!parsed.ok) return parsed;

  const results: GlobalSearchResult[] = [];
  const counts = Object.fromEntries(SEARCH_KINDS.map((kind) => [kind, 0])) as Record<SearchKind, number>;
  const truncated: SearchKind[] = [];
  for (const kind of kindsFor(request)) {
    const found = resultsForKind(kind, parsed.value, request);
    results.push(...found.results);
    counts[kind] = found.total;
    if (found.total > found.results.length) truncated.push(kind);
  }

  const { facets, freeText, literal } = parsed.value;
  return { ok: true, value: { query: request.query, parsed: { facets, freeText, literal }, results, counts, truncated } };
}
