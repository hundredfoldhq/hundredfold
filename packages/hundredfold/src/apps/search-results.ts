/**
 * What an app's `search` returns is the app's own data, so it is checked and cut here before anything shows it: in the
 * worker, so a huge answer is never copied between threads, and again on the gateway's thread, which trusts neither.
 */

export interface SearchResult {
  id: string;
  title: string;
  subtitle?: string;
  /** Below `/apps/<id>`; absent for the app's page itself. */
  path?: string;
}

export const MAX_RESULTS = 10;
export const MAX_ID = 200;
export const MAX_TITLE = 200;
export const MAX_SUBTITLE = 300;
export const MAX_PATH = 500;
/** Entries looked at to find the ten: an app that answers with a million rows is not walked through. */
const MAX_SCANNED = 100;
/** Past the size of ten results at their longest, with every character escaped. */
const MAX_JSON = 100_000;

/** A backslash, a control character or a space at either end changes what a browser reads an address as. */
const UNSAFE_CHARS = /[\\\u0000-\u001f\u007f]|^\s|\s$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A path that stays below the app's own address: no other host, no scheme, no `.` or `..` step, written or encoded. */
export function isAppSubPath(path: string): boolean {
  if (path.length > MAX_PATH || UNSAFE_CHARS.test(path) || HAS_SCHEME.test(path) || path.startsWith("//")) return false;
  const pathname = path.split(/[?#]/, 1)[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (UNSAFE_CHARS.test(decoded)) return false;
  return !decoded.split("/").some((step) => step === "." || step === "..");
}

function clip(value: unknown, max: number): string | undefined {
  // A cut through the middle of a character drops the half that is left.
  return typeof value === "string" && value ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") : undefined;
}

function cleanOne(value: unknown): SearchResult | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, title, subtitle, path } = value as Record<string, unknown>;
  // An id is not cut: two long ids must not become one.
  const key = typeof id === "string" && id.length <= MAX_ID ? id : "";
  const heading = clip(title, MAX_TITLE);
  if (!key || !heading) return null;
  return { id: key, title: heading, ...extrasOf(clip(subtitle, MAX_SUBTITLE), path) };
}

function extrasOf(subtitle: string | undefined, path: unknown): Pick<SearchResult, "subtitle" | "path"> {
  return {
    ...(subtitle ? { subtitle } : {}),
    ...(typeof path === "string" && path && isAppSubPath(path) ? { path } : {}),
  };
}

/** The first ten well-formed results, or none when the answer is not a list. */
export function cleanResults(value: unknown): SearchResult[] {
  if (!Array.isArray(value)) return [];
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(value.length, MAX_SCANNED) && results.length < MAX_RESULTS; i++) {
    const result = cleanOne(value[i]);
    if (!result || seen.has(result.id)) continue;
    seen.add(result.id);
    results.push(result);
  }
  return results;
}

/** The results in a worker's answer; null when it cannot be read, which drops the app from the answer. */
export function readResults(json: string): SearchResult[] | null {
  if (json.length > MAX_JSON) return null;
  try {
    return cleanResults(JSON.parse(json));
  } catch {
    return null;
  }
}
