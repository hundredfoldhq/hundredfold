/** A function returns one JSON value (contract §3). `JSON.stringify` would turn what is not JSON into `{}` or nothing
 *  at all, so such a value fails the call instead. */

const DROPPED = new Set(["function", "symbol", "bigint"]);

function kindOf(value: unknown): string | null {
  if (DROPPED.has(typeof value)) return `a ${typeof value}`;
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (value instanceof Map || value instanceof Set) return `a ${value.constructor.name}`;
  if (value instanceof Promise) return "a Promise that was not awaited";
  return null;
}

/** The value as JSON text. Nothing returned is `null`; a property that is `undefined` is left out. */
export function encodeResult(value: unknown): string {
  if (value === undefined) return "null";
  return JSON.stringify(value, (key, entry: unknown) => {
    const problem = kindOf(entry);
    if (problem) throw new TypeError(`returned a value that is not JSON: ${problem}${key ? ` at "${key}"` : ""}`);
    return entry;
  });
}
