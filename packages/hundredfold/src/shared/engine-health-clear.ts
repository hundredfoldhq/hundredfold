import { isSpent, localHostName, METERED_WINDOW_REASON, readStore, writeStore, type EngineHealth, type EngineHealthReading } from "./engine-health-store.js";
import type { EngineLimitWindow } from "./types.js";

/**
 * Ending an engine-health record early, on evidence that the limit it records
 * has lifted.
 *
 * A record states when a limit reopens, and a provider can lift a limit sooner
 * (an early reset, an offered reset the operator took). Left alone the record
 * keeps the account out until its stated reopening. A clear replaces it with a
 * positive `ok` record carrying `clearedAt`: a record that merely lapsed reads
 * back `ok` without one, and only a positive clear may end a held stand-in early.
 *
 * Only an unspent `exhausted` or `degraded` record is ever cleared, and only by
 * evidence newer than the record: a reading taken, or a turn begun, after the
 * limit was observed. An account-wide record (no `host`) is cleared by evidence
 * from anywhere. A record about one machine is cleared only by evidence from that
 * machine, and only an opencode one (it carries a `failureClass`): any other
 * record about one machine's login is the auth watch's to write.
 */

/** The record evidence from `on` (a remote host; absent = this machine) may clear, or undefined when it may not. */
function clearable(store: EngineHealthReading, key: string, now: Date, on?: string): EngineHealth | undefined {
  const record = store[key];
  if (!record || record.state === "ok" || isSpent(record, now)) return undefined;
  if (record.host !== undefined && (record.failureClass === undefined || record.host !== (on ?? localHostName()))) return undefined;
  return record;
}

/** Whether `evidenceMs` (a reading's time, a turn's start) is strictly newer than the observation the record rests on. */
function newerThanRecord(record: EngineHealth, evidenceMs: number): boolean {
  const observed = record.observedAt === undefined ? NaN : Date.parse(record.observedAt);
  return Number.isFinite(observed) && Number.isFinite(evidenceMs) && evidenceMs > observed;
}

function clearRecord(store: EngineHealthReading, key: string, reason: string, now: Date): void {
  const stamp = now.toISOString();
  writeStore({ ...store, [key]: { state: "ok", clearedAt: stamp, observedAt: stamp, reason } });
}

/** Whether a reading shows headroom on every window, and still shows the window the record names. */
function showsHeadroom(record: EngineHealth, windows: readonly EngineLimitWindow[]): boolean {
  if (windows.length === 0) return false;
  if (!windows.every((window) => typeof window.usedPercent === "number" && window.usedPercent < 100)) return false;
  return record.window === undefined || windows.some((window) => window.name === record.window);
}

/**
 * Clear `key` when a usage reading taken after the limit was observed shows every
 * window under 100% (and the window the record names among them). One spent
 * window, or a reading older than the record, clears nothing.
 */
export function clearContradictedHealth(
  key: string,
  windows: readonly EngineLimitWindow[] | undefined,
  readAtMs: number,
  now: Date = new Date(),
): void {
  const store = readStore();
  const record = clearable(store, key, now);
  if (!record || !newerThanRecord(record, readAtMs) || !showsHeadroom(record, windows ?? [])) return;
  clearRecord(store, key, "usage reading shows headroom", now);
}

/**
 * Clear `key` after a 5-hour limit reset the gateway itself made and then proved by a reading. Such a reading often has
 * no 5-hour window at all, which {@link showsHeadroom} rightly does not take as headroom; here the proof stands in for
 * it. Only a record of that limit observed before the proving reading was asked for is cleared: one naming the `5h`
 * window, or one naming none (as a turn records it) while the reading shows no other window spent.
 */
export function clearResetFiveHourHealth(key: string, provenAtMs: number, otherSpent: boolean, now: Date = new Date()): void {
  const store = readStore();
  const record = clearable(store, key, now);
  if (!record || !newerThanRecord(record, provenAtMs)) return;
  if (record.window !== "5h" && (record.window !== undefined || otherSpent)) return;
  clearRecord(store, key, "the 5-hour limit was reset", now);
}

/** A Claude account's windows that every model's turns count against (its per-model buckets are named `7d <model>`). */
const CLAUDE_ACCOUNT_WINDOWS: readonly string[] = ["5h", "7d"];
/** A Claude account key: the default login, a local profile (`claude:<key>`) or a remote login (`claude@…`). */
const CLAUDE_ACCOUNT_KEY = /^claude($|[:@])/;

/**
 * Whether a turn served on `servedModel` contradicts the limit the record holds.
 * The newest limit a turn hit stamps its model, and the bucket may be that model's
 * own, so only a turn on that model counts. Otherwise a Claude account's spent
 * account-wide window does, whatever the model; a window scoped to one model, or
 * any other engine's (whose readings do not say which windows its models share),
 * is left to readings. A record naming neither came from a turn on the CLI default:
 * only a turn on the default counts, since an unnamed default may not be the model served.
 * A record the opencode usage meter wrote is never contradicted by a turn: it states that a quota window of the
 * provider is spent (a model's own may be, while another's is served), and the meter's next reading lifts it.
 */
function servedContradicts(key: string, record: EngineHealth, servedModel: string | undefined, servedOn: string | undefined): boolean {
  if (record.reason === METERED_WINDOW_REASON) return false;
  // A turn the provider served says its key works, and one on the model says the model is enabled (the key is the
  // provider's or the model's, as written), but only for the machine it ran on: a turn on another host used that
  // host's credential, and says nothing about the one this record was written against. A record naming its host has
  // already been matched to the turn's by `clearable`; one naming none was written here.
  if (record.failureClass === "auth" || record.failureClass === "model-access") return record.host !== undefined || servedOn === undefined;
  if (record.model !== undefined) return record.model === servedModel;
  if (record.window !== undefined) return CLAUDE_ACCOUNT_KEY.test(key) && CLAUDE_ACCOUNT_WINDOWS.includes(record.window);
  return servedModel === undefined;
}

/**
 * Clear `key` when a turn that began after the limit was observed was served (a
 * turn that started before someone else observed the limit proves nothing about
 * it) and the turn's model says something about the limit held: see {@link servedContradicts}.
 * `servedOn` is the host the turn ran on, when it is not this machine.
 */
export function recordEngineServed(key: string, turnStartedAtMs: number, servedModel: string | undefined, now: Date = new Date(), servedOn?: string): void {
  const store = readStore();
  const record = clearable(store, key, now, servedOn);
  if (!record || !newerThanRecord(record, turnStartedAtMs) || !servedContradicts(key, record, servedModel, servedOn)) return;
  clearRecord(store, key, "a turn was served", now);
}

/** Whether the record holds a signed-out login, and not one on a machine other than `host`. */
function isSignedOutOn(record: EngineHealth, host: string): boolean {
  if (record.host !== undefined && record.host !== host) return false;
  return record.failureClass === "auth" || (record.failureClass === undefined && record.host !== undefined);
}

/**
 * Clear `key` when what it holds is a signed-out login on `host`, and nothing else: a usage limit recorded under the
 * same key stands. Two writers record one: opencode's carries `failureClass: "auth"`, and the Claude auth watch's is
 * the only record about one machine with no failure class. `turnStartedAtMs`: the evidence is a turn that was served, which
 * counts only if it began after the refusal; absent, the evidence is of now.
 */
export function clearSignedOutHealth(key: string, host: string, now: Date = new Date(), turnStartedAtMs?: number): void {
  const store = readStore();
  const record = store[key];
  if (!record || record.state === "ok" || !isSignedOutOn(record, host)) return;
  if (turnStartedAtMs !== undefined && !newerThanRecord(record, turnStartedAtMs)) return;
  clearRecord(store, key, "signed in again", now);
}

/** Write a clear over `key`'s record whatever it holds, for the operator. Returns what it replaced; a key with no record is left alone (a mistyped key must not leave a stray record behind). */
export function clearEngineHealthByOperator(key: string, now: Date = new Date()): EngineHealth | undefined {
  const store = readStore();
  const replaced = store[key];
  if (replaced) clearRecord(store, key, "cleared by the operator", now);
  return replaced;
}
