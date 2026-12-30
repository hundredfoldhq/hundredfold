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
import { withoutUnsetRuleNumbers } from "../work-grants/config.js";

const REDACTED_SECRET = "***";

/**
 * Any run of asterisks is the sentinel, whole or not. A page that lets the mask be edited sends
 * `**` after one Backspace, and no real secret is made of asterisks alone, so none is ever written,
 * in a list of secrets either.
 */
const isMask = (value: unknown): boolean => (Array.isArray(value) ? value.some(isMask) : typeof value === "string" && /^\*+$/.test(value));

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
 * An absent or empty value has nothing to hide.
 */
function holdsSecret(key: string, value: unknown): boolean {
  if (!isSensitiveConfigKey(key)) return false;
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
  return asServed(withoutAppSettings(Object.fromEntries(savable))) as Record<string, unknown>;
}

/** An app names its own settings, so a secret one need not look like a secret to `isSensitiveConfigKey`; and a redacted
 *  value would be written back over the real one. `apps.settings` is left out of the document altogether: a PUT keeps what
 *  it omits, and the app's own settings route reads and saves it. */
function withoutAppSettings(document: Record<string, unknown>): Record<string, unknown> {
  if (!isMapping(document.apps)) return document;
  const { settings: _settings, ...apps } = document.apps;
  return { ...document, apps };
}

/** A mapping of settings, as opposed to a scalar, a list or any other object. */
function isMapping(value: unknown): value is Record<string, unknown> {
  const prototype: unknown = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  return prototype === Object.prototype || prototype === null;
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

/** Whether a list entry has no id, so that a save writes it as it is sent instead of merging it into a stored one. */
const hasNoId = (entry: Record<string, unknown>): boolean => entry.id === undefined || entry.id === null;

/** Whether JSON can carry this value: it has no word for infinity, and a null is something else. */
const isSendable = (value: unknown): boolean => value !== null && !(typeof value === "number" && !Number.isFinite(value));

/**
 * `value` without the keys that hold nothing (`guildId:` waiting to be filled in), wherever a save is merged into the
 * file: there a null is a request to delete, and what is left out is kept. A table, a list inside
 * a list and a list entry with no id are written as they are sent, so those are served with every key they have.
 */
function withoutEmptyKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => (isMapping(entry) && !hasNoId(entry) ? withoutEmptyKeys(entry) : entry));
  if (!isMapping(value)) return value;
  const held = Object.entries(value).filter(([, child]) => isSendable(child));
  return Object.fromEntries(held.map(([key, child]) => [key, REPLACED_NOT_MERGED_KEYS.has(key) ? tableAsServed(child) : withoutEmptyKeys(child)]));
}

/** A table is replaced by what is sent, so every key of it is served. */
function tableAsServed(value: unknown): unknown {
  if (!isMapping(value)) return withoutEmptyKeys(value);
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, tableAsServed(child)]));
}

/** What a stored value looks like to whoever reads the config: the form a save is compared with. */
const asServed = (value: unknown): unknown => sanitizeConfigForApi(withoutEmptyKeys(value));

/** `value` without any key that holds nothing, so that two mappings can be told apart by what they do hold. */
function heldBy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(heldBy);
  if (!isMapping(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, child]) => child !== null).map(([key, child]) => [key, heldBy(child)]));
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
  return Object.entries(value).some(([key, child]) => (isSensitiveConfigKey(key) && isMask(child)) || holdsMask(child));
}

/** The secrets of `stored` that the sentinels in `item` stand for, or null if it lacks any of them. */
function maskedSecretsFrom(stored: Record<string, unknown>, item: Record<string, unknown>): Record<string, unknown> | null {
  const secrets: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (isSensitiveConfigKey(key) && isMask(value)) {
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

/** A stored entry that was sent back as it was served, under the id it was sent with. */
const asStored = (stored: Record<string, unknown>, item: Record<string, unknown>): Record<string, unknown> =>
  hasNoId(item) && hasNoId(stored) ? stored : { ...stored, id: item.id };

/** The entry as sent, with the stored secret in place of each sentinel. */
function withSecrets(item: Record<string, unknown>, secrets: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => {
    if (!Object.hasOwn(secrets, key)) return [key, value];
    const secret = secrets[key];
    return [key, isMapping(value) && isMapping(secret) ? withSecrets(value, secret) : secret];
  }));
}

/**
 * Entries that share an id, or have none, cannot be told apart by it. They are paired
 * with the stored ones of that id by position, and only as a whole: as many sent as
 * stored, each still exactly as the one in its place was served. Judged one at a time,
 * an edit that made one look like another would take the other's secret. Short of that,
 * an entry is given only a secret that every one of them holds.
 */
function mergeAlike(entry: Entry, item: Record<string, unknown>, stored: Record<string, unknown>[], sent: Entry[]): unknown {
  const untouched = sent.length === stored.length
    && sent.every((other, at) => isDeepStrictEqual(heldBy(asRead(other)), heldBy(asServed(stored[at]))));
  if (untouched) return asStored(stored[sent.indexOf(entry)]!, item);
  if (!holdsMask(item)) return hasNoId(item) ? item : deepMerge({}, item);
  const [secrets, ...others] = stored.map((candidate) => maskedSecretsFrom(candidate, item));
  if (secrets && others.every((other) => isDeepStrictEqual(other, secrets))) return hasNoId(item) ? withSecrets(item, secrets) : deepMerge(secrets, item);
  const which = hasNoId(item) ? "entries with no id" : `two entries called "${String(entry.claim)}"`;
  throw refusal(item, `there are ${which} holding different secrets, so it is not certain which is which. Remove them and add them again.`);
}

/** Whether nothing names this entry: it has no id, and was not stored under one. */
function isNameless(entry: Entry): boolean {
  return isMapping(entry.value) && hasNoId(entry.value) && (entry.claim === undefined || entry.claim === null);
}

/**
 * What an entry that claims nothing stored may still be merged over, when it holds a
 * sentinel. Only a certain pairing counts: the one such entry there is against the one
 * unclaimed stored entry of its type, from a caller that did not say which it was.
 * Anything else would be a guess at whose secret it is.
 */
function certainSource(entry: Entry, item: Record<string, unknown>, { unclaimed, orphans }: Pairing): Record<string, unknown> | null {
  if (entry.said || orphans.length !== 1 || unclaimed.length !== 1 || unclaimed[0]!.type !== item.type) return null;
  return maskedSecretsFrom(unclaimed[0]!, item);
}

function mergeEntry(entry: Entry, pairing: Pairing, entries: Entry[]): unknown {
  const item = entry.value;
  if (!isMapping(item)) return item;
  if (isNameless(entry)) return mergeAlike(entry, item, pairing.stored.filter(hasNoId), entries.filter(isNameless));
  const matches = entry.claim === undefined || entry.claim === null ? [] : pairing.stored.filter((other) => other.id === entry.claim);
  if (matches.length === 1) return deepMerge(matches[0]!, item);
  if (matches.length > 1) return mergeAlike(entry, item, matches, entries.filter((other) => other.claim === entry.claim));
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
  const stored = Array.isArray(target) && target.length === source.length ? target : [];
  return entries.map((entry, at) => (Array.isArray(entry.value) ? mergeNestedList(entry.value, stored[at]) : mergeEntry(entry, pairing, entries)));
}

/** A list inside a list has nothing to pair it by but its place: with a sentinel in it, it is the stored one unchanged or refused. */
function mergeNestedList(sent: unknown[], stored: unknown): unknown {
  if (!holdsMask(sent)) return sent;
  if (isDeepStrictEqual(heldBy(sent), heldBy(asServed(stored)))) return stored;
  throw refusal({}, "it is not certain which stored secret belongs to an entry of a nested list. Enter its token again.");
}

/** A table as sent, which replaces the stored one, with the stored secret in place of each sentinel. */
function replaceTable(sent: unknown, stored: unknown): unknown {
  if (Array.isArray(sent)) return mergeArrayItems(sent, stored);
  if (!isMapping(sent)) return sent;
  const from = isMapping(stored) ? stored : {};
  return Object.fromEntries(Object.entries(sent).flatMap(([key, value]) => {
    if (!isSensitiveConfigKey(key) || !isMask(value)) return [[key, replaceTable(value, from[key])]];
    return Object.hasOwn(from, key) ? [[key, from[key]]] : [];
  }));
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
  return withoutUnsetRuleNumbers(deepMerge(existing, update));
}

export function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = target[key];
    // A sanitized secret keeps the stored value; an explicit null clears the field.
    if (isSensitiveConfigKey(key) && isMask(sv)) continue;
    if (sv === null) delete result[key];
    else if (REPLACED_NOT_MERGED_KEYS.has(key)) result[key] = replaceTable(sv, tv);
    else if (Array.isArray(sv)) result[key] = mergeArrayItems(sv, tv);
    // A mapping the file does not have yet is merged over nothing, so no sentinel reaches it either.
    else if (isMapping(sv)) result[key] = deepMerge(isMapping(tv) ? tv : {}, sv);
    else result[key] = sv;
  }
  return result;
}
