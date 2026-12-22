/**
 * The config document as it crosses the API: redacted on the way out, merged back
 * over the file on the way in.
 *
 * The two halves belong together because they are one round trip. `sanitizeConfigForApi`
 * replaces every secret with a sentinel so the UI never holds one, and `deepMerge`
 * recognises that same sentinel coming back and keeps what is already on disk —
 * split them apart and a PUT writes "***" into config.yaml as a literal token.
 */
import { isDeepStrictEqual } from "node:util";

const REDACTED_SECRET = "***";

export function isSensitiveConfigKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    normalized.includes("token") ||
    normalized.includes("secret") ||
    normalized.includes("apikey") ||
    normalized.includes("privatekey") ||
    normalized.includes("password") ||
    normalized === "authorization"
  );
}

/**
 * Whether this key/value pair is a secret worth replacing with the sentinel.
 * An absent or empty value has nothing to hide, and `tokenThreshold` is a count
 * that only looks like a credential to a substring match on the key.
 */
function holdsSecret(key: string, value: unknown): boolean {
  if (!isSensitiveConfigKey(key)) return false;
  if (key === "tokenThreshold" && typeof value === "number") return false;
  return value !== undefined && value !== null && value !== "";
}

/**
 * Replace any secret-bearing fields with the "***" sentinel before sending
 * config to the UI.
 * deepMerge round-trips the sentinel back to the original value on PUT.
 */
export function sanitizeConfigForApi<T>(value: T, key = ""): T {
  if (holdsSecret(key, value)) return REDACTED_SECRET as T;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeConfigForApi(item)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      out[childKey] = sanitizeConfigForApi(childValue, childKey);
    }
    return out as T;
  }
  return value;
}

/**
 * config.yaml as GET /api/config serves it: secrets replaced with the sentinel, and
 * only the keys a PUT may carry. GET and PUT are one round trip — the Settings page
 * saves back the document it was handed — so serving a key the PUT refuses ("Unknown
 * config keys: ...") makes every save from that page fail, and one key config.yaml
 * holds that this build does not declare is enough to do it. Dropping it here costs
 * nothing: a PUT deep-merges into the file, so what the body omits stays on disk.
 */
export function configDocumentForApi(config: object, savableKeys: string[]): Record<string, unknown> {
  const savable = Object.entries(config).filter(([key]) => savableKeys.includes(key));
  return sanitizeConfigForApi(Object.fromEntries(savable));
}

/** A YAML mapping, as opposed to a scalar or a list. */
function isMapping(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A save this merge will not write, because an entry could be given a secret that is not its own. */
export class ConfigRefusal extends Error {
  constructor(
    readonly code: "CONFIG_SECRET_UNPAIRED" | "CONFIG_DUPLICATE_ID",
    message: string,
    readonly instanceId?: string,
  ) {
    super(message);
  }
}

/** Whether a sentinel still stands where a secret belongs, at any depth. */
function holdsMask(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsMask);
  if (!isMapping(value)) return false;
  return Object.entries(value).some(([key, child]) => (isSensitiveConfigKey(key) && child === REDACTED_SECRET) || holdsMask(child));
}

/** The secrets of `stored` that the sentinels in `item` stand for, or null if it lacks any of them. */
function maskedSecretsFrom(stored: Record<string, unknown>, item: Record<string, unknown>): Record<string, unknown> | null {
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (isSensitiveConfigKey(key) && value === REDACTED_SECRET) {
      if (stored[key] === undefined) return null;
      secrets[key] = stored[key];
    } else if (holdsMask(value)) {
      const from = stored[key];
      const nested = isMapping(value) && isMapping(from) ? maskedSecretsFrom(from, value) : null;
      if (!nested) return null;
      secrets[key] = nested;
    }
  }
  return secrets;
}

/**
 * One list entry as sent. `storedId` is for the request only and is never written:
 * the id the caller read this entry under, or null for one it has just added.
 * A caller that does not send it is taken to mean the entry's own `id`.
 */
function readEntry(sent: unknown) {
  if (!isMapping(sent)) return { value: sent, claim: undefined, said: false };
  const { storedId, ...value } = sent;
  const said = storedId !== undefined;
  return { value, claim: said ? storedId : value.id, said };
}

type Entry = ReturnType<typeof readEntry>;

/** The stored entries a list may be merged with, and what in it has to be paired by deduction. */
interface Pairing {
  stored: Record<string, unknown>[];
  /** Stored entries that no sent one claims. */
  unclaimed: Record<string, unknown>[];
  /** Sent entries that hold a sentinel and claim nothing stored. */
  orphans: Entry[];
}

function pairingOf(entries: Entry[], target: unknown): Pairing {
  const stored = Array.isArray(target) ? target.filter(isMapping) : [];
  const claims = new Set<unknown>(entries.map((entry) => entry.claim).filter((claim) => claim !== undefined && claim !== null));
  const claimed = (id: unknown) => id !== undefined && stored.some((other) => other.id === id);
  return {
    stored,
    unclaimed: stored.filter((entry) => !claims.has(entry.id)),
    orphans: entries.filter((entry) => holdsMask(entry.value) && !claimed(entry.claim)),
  };
}

function refusal(item: Record<string, unknown>, why: string): ConfigRefusal {
  const id = typeof item.id === "string" ? item.id : undefined;
  return new ConfigRefusal("CONFIG_SECRET_UNPAIRED", `Nothing was saved: ${why}`, id);
}

function unpaired(item: Record<string, unknown>): ConfigRefusal {
  const whose = typeof item.id === "string" && item.id ? `"${item.id}"` : "an entry with no id";
  return refusal(item, `it is not certain which stored secret belongs to ${whose}. Enter its token again.`);
}

/** The entry as its caller read it: under the id it claims. */
function asRead(entry: Entry): unknown {
  return typeof entry.claim === "string" && isMapping(entry.value) ? { ...entry.value, id: entry.claim } : entry.value;
}

/**
 * An entry claiming an id the file holds more than once. It is merged over a stored
 * one only where which is which is plain: it is still as that one was served (and,
 * of several served alike, all are still here, in their order). Otherwise it takes
 * nothing from either but a secret that both hold, so no secret changes hands.
 */
function mergeDuplicate(entry: Entry, item: Record<string, unknown>, matches: Record<string, unknown>[], entries: Entry[]): unknown {
  const read = asRead(entry);
  const twins = matches.filter((match) => isDeepStrictEqual(sanitizeConfigForApi(match), read));
  const peers = entries.filter((other) => other.claim === entry.claim && isDeepStrictEqual(asRead(other), read));
  if (twins.length > 0 && (twins.length === peers.length || twins.every((twin) => isDeepStrictEqual(twin, twins[0])))) {
    return deepMerge(twins[peers.indexOf(entry)] ?? twins[0]!, item);
  }
  if (!holdsMask(item)) return deepMerge({}, item);
  const [secrets, ...others] = matches.map((match) => maskedSecretsFrom(match, item));
  if (secrets && others.every((other) => isDeepStrictEqual(other, secrets))) return deepMerge(secrets, item);
  throw refusal(item, `two entries are called "${String(entry.claim)}" and hold different secrets, so it is not certain which is which. Remove both and add it again.`);
}

/**
 * What an entry that claims nothing stored may still be merged over, when it holds a
 * sentinel. Only a certain pairing counts: an entry with no id that is exactly as it
 * was served, or the one such entry there is against the one unclaimed stored entry
 * of its type. Anything else would be a guess at whose secret it is.
 */
function certainSource(entry: Entry, item: Record<string, unknown>, { stored, unclaimed, orphans }: Pairing): Record<string, unknown> | null {
  if (entry.said && entry.claim !== null) return null;
  if (item.id === undefined) {
    const twins = stored.filter((candidate) => isDeepStrictEqual(sanitizeConfigForApi(candidate), item));
    if (twins.length > 0 && twins.every((twin) => isDeepStrictEqual(twin, twins[0]))) return twins[0]!;
  }
  if (entry.said || orphans.length !== 1 || unclaimed.length !== 1 || unclaimed[0]!.type !== item.type) return null;
  return maskedSecretsFrom(unclaimed[0]!, item);
}

function mergeEntry(entry: Entry, pairing: Pairing, entries: Entry[]): unknown {
  const item = entry.value;
  if (!isMapping(item)) return item;
  const matches = entry.claim === undefined || entry.claim === null ? [] : pairing.stored.filter((other) => other.id === entry.claim);
  if (matches.length === 1) return deepMerge(matches[0]!, item);
  if (matches.length > 1) return mergeDuplicate(entry, item, matches, entries);
  if (!holdsMask(item)) return item.id === undefined ? item : deepMerge({}, item);
  const source = certainSource(entry, item, pairing);
  if (!source) throw unpaired(item);
  return deepMerge(source, item);
}

/**
 * A list replaces what is on disk, except that an entry paired with a stored one is
 * merged into it — that is what lets a connector instance keep the token the UI only
 * ever saw as a sentinel. The sentinel itself is never written: an entry whose secret
 * cannot be told for certain refuses the whole save.
 */
function mergeArrayItems(source: unknown[], target: unknown): unknown[] {
  const entries = source.map(readEntry);
  const pairing = pairingOf(entries, target);
  return entries.map((entry) => mergeEntry(entry, pairing, entries));
}

function connectorInstances(document: Record<string, unknown>): Record<string, unknown>[] {
  const connectors = document.connectors;
  return isMapping(connectors) && Array.isArray(connectors.instances) ? connectors.instances.filter(isMapping) : [];
}

/**
 * Two connectors must not come to share an id. A pair the file already holds is left
 * alone, so that it does not block every other save: only a list with more of an id
 * than the file has, or one that moved an entry onto it, is refused.
 */
function refuseNewDuplicateIds(existing: Record<string, unknown>, update: Record<string, unknown>): void {
  const stored = connectorInstances(existing);
  const sent = connectorInstances(update);
  for (const { id } of sent) {
    const sharing = sent.filter((instance) => instance.id === id);
    if (id === undefined || sharing.length < 2) continue;
    const grew = sharing.length > stored.filter((instance) => instance.id === id).length;
    const moved = sharing.some((instance) => instance.storedId !== undefined && instance.storedId !== id);
    if (grew || moved) {
      const name = String(id);
      throw new ConfigRefusal("CONFIG_DUPLICATE_ID", `Nothing was saved: two connector instances are called "${name}". Give each its own Instance ID.`, name);
    }
  }
}

/** The file as a PUT of `update` would leave it. Throws `ConfigRefusal`. */
export function mergeConfigUpdate(existing: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
  refuseNewDuplicateIds(existing, update);
  return deepMerge(existing, update);
}

/**
 * Config keys whose mapping value is a complete table rather than a patch, so a
 * PUT replaces it instead of unioning with what is on disk.
 *
 * Without this, removing one entry from `fallbackModelMap` cannot be expressed:
 * the PUT carries the map the operator wants, the merge adds the dropped key
 * back off disk, and the row reappears on the next reload. Arrays already behave
 * this way, which is why editing the `fallback` chain never had the bug.
 * `engines.opencode.usageLimits.monthlyUsd` is the same kind of table.
 */
const REPLACED_NOT_MERGED_KEYS = new Set(["fallbackModelMap", "monthlyUsd"]);

export function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = target[key];
    // A sanitized secret keeps the stored value; an explicit null clears the field.
    if (isSensitiveConfigKey(key) && sv === REDACTED_SECRET) continue;
    if (sv === null) delete result[key];
    else if (REPLACED_NOT_MERGED_KEYS.has(key)) result[key] = sv;
    else if (Array.isArray(sv)) result[key] = mergeArrayItems(sv, tv);
    // A mapping the file does not have yet is merged over nothing, so no sentinel reaches it either.
    else if (isMapping(sv)) result[key] = deepMerge(isMapping(tv) ? tv : {}, sv);
    else result[key] = sv;
  }
  return result;
}
