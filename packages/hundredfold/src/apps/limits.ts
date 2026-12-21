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
