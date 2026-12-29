/** Stored-size caps (research R5). Read by the gateway and by the worker, which refuses an oversize value before posting it. */

export const MAX_VALUE_BYTES = 256 * 1024;
export const MAX_APP_SHARED_BYTES = 5 * 1024 * 1024;

export const VALUE_CAP = "256 KB";
export const APP_CAP = "5 MB";

/** A value as the JSON text it is stored as, or undefined for one that JSON cannot carry at all. */
export function encodeJson(value: unknown): string | undefined {
  return JSON.stringify(value);
}

export const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");

export const overValueCap = (bytes: number) => bytes > MAX_VALUE_BYTES;

export const sizeInKb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/** A `ctx.storage` value as stored, or the reason it cannot be. */
export function storageText(key: string, value: unknown): string {
  const text = encodeJson(value);
  // JSON.stringify returns undefined for undefined, functions and symbols. Saying so beats better-sqlite3's
  // "Invalid value" on the bind.
  if (text === undefined) throw new TypeError(`app storage values must be JSON-serializable; set("${key}") got ${typeof value}`);
  if (overValueCap(bytesOf(text))) throw new RangeError(`app storage values are capped at ${VALUE_CAP}; set("${key}") got ${sizeInKb(bytesOf(text))}`);
  return text;
}

/**
 * What an app hands a timer or a side session: copied to the gateway's thread and stored, so capped as a stored value is.
 * `verb` names the call in the refusal. Gives the value as it is to be posted, which for `undefined` is nothing.
 */
export function cappedValue<T>(verb: string, what: "payload" | "prompt", value: T): T {
  if (value === undefined) return value;
  const text = encodeJson(value);
  if (text === undefined) throw new TypeError(`${verb}: the ${what} must be JSON-serializable, got ${typeof value}`);
  if (overValueCap(bytesOf(text))) throw new RangeError(`${verb}: the ${what} is capped at ${VALUE_CAP}; this one is ${sizeInKb(bytesOf(text))}`);
  return JSON.parse(text) as T;
}

const CUT_MARKER = `\n[cut here: an app is given at most ${VALUE_CAP} of an answer]`;

/** Text as it is, or as much of it as fits the cap with a line saying it was cut. */
export function cutToCap(text: string): string {
  const fits = (candidate: string) => !overValueCap(bytesOf(JSON.stringify(candidate)));
  // A character is at least a byte, so nothing past the cap's length can be kept.
  if (text.length <= MAX_VALUE_BYTES && fits(text)) return text;
  let low = 0;
  let high = Math.min(text.length, MAX_VALUE_BYTES);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(text.slice(0, mid) + CUT_MARKER)) low = mid;
    else high = mid - 1;
  }
  // Not through the middle of a surrogate pair.
  const last = text.charCodeAt(low - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? low - 1 : low) + CUT_MARKER;
}
