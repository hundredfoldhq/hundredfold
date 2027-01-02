import fs from "node:fs";
import path from "node:path";
import { CRON_SLOTS } from "../shared/paths.js";
import { logger } from "../shared/logger.js";
import { replacePrivateFile } from "../shared/durable-write.js";
import type { CronCatchUp } from "../shared/types.js";

/** A run that was claimed and has not settled. */
export interface InFlightRun {
  fireIso: string;
  /** The scheduled time it is the run of. */
  slot: string;
  /** `through` as it was before the claim, to go back to if the run never started. */
  previous: string;
  /** Already the second try of a lost run, so it is not tried again. */
  retry: boolean;
  catchUp?: CronCatchUp;
  /** A built-in action: it has no chat to look for, and once claimed it happened. */
  action?: true;
}

/** What is kept for one job that runs when its time was missed. */
export interface SlotRecord {
  schedule: string;
  zone: string;
  /** Every scheduled time at or before this instant is dealt with. */
  through: string;
  /** The age limit `through` was last brought up to, in days. */
  maxAgeDays?: number;
  /** The last run claimed, which names its chat. */
  lastFire?: string;
  inFlight?: InFlightRun;
  /** A run that never started, waiting to be claimed once more. */
  retry?: { slot: string; fireIso: string };
}

export type Slots = Map<string, SlotRecord>;

/** Set while the file could not be written: what was claimed is then held here, so it is not claimed twice. */
let held: Slots | undefined;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isInstant = (value: unknown): boolean => typeof value === "string" && Number.isFinite(Date.parse(value));

/** Absent, or an object whose named fields are all instants. */
const hasInstants = (value: unknown, fields: string[]): boolean =>
  value === undefined || (isObject(value) && fields.every((field) => isInstant(value[field])));

function isRecordShape(value: unknown): value is SlotRecord {
  return isObject(value) && typeof value.schedule === "string" && typeof value.zone === "string" && isInstant(value.through)
    && (value.maxAgeDays === undefined || typeof value.maxAgeDays === "number") && (value.lastFire === undefined || isInstant(value.lastFire))
    && hasInstants(value.inFlight, ["fireIso", "slot", "previous"]) && hasInstants(value.retry, ["fireIso", "slot"]);
}

function parse(raw: string): Slots | undefined {
  try {
    const jobs = (JSON.parse(raw) as { jobs?: unknown } | null)?.jobs;
    if (!isObject(jobs)) return undefined;
    const entries = Object.entries(jobs);
    return entries.every(([, record]) => isRecordShape(record)) ? new Map(entries as Array<[string, SlotRecord]>) : undefined;
  } catch {
    return undefined;
  }
}

/** The record, or undefined when the file is there and cannot be read: nothing may then be written over it. */
function readSlots(): Slots | undefined {
  if (held) return structuredClone(held);
  let raw: string;
  try {
    raw = fs.readFileSync(CRON_SLOTS, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    return unreadable(err);
  }
  const slots = parse(raw);
  if (slots) return slots;
  const backup = `${CRON_SLOTS}.corrupt-${Date.now()}`;
  try {
    fs.copyFileSync(CRON_SLOTS, backup);
  } catch (err) {
    return unreadable(err);
  }
  logger.warn(`${CRON_SLOTS} is corrupt; a copy is at ${backup}, and jobs that run when missed start counting from now`);
  writeSlots(new Map());
  return new Map();
}

function unreadable(err: unknown): undefined {
  logger.error(`Failed to read ${CRON_SLOTS}; jobs that run when missed wait until it can be: ${err instanceof Error ? err.message : err}`);
  return undefined;
}

function writeSlots(slots: Slots): void {
  try {
    fs.mkdirSync(path.dirname(CRON_SLOTS), { recursive: true });
    replacePrivateFile(CRON_SLOTS, JSON.stringify({ jobs: Object.fromEntries(slots) }, null, 2) + "\n");
    held = undefined;
  } catch (err) {
    held = slots;
    logger.error(`Failed to write ${CRON_SLOTS}; holding the cron record in memory: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * Read the record, let `change` edit it, and write it back if `change` says it did. Read from disk each time, so a gateway
 * that is on its way out only ever alters the entry it owns, never writing an old copy over its replacement's.
 * False, and `change` not called, when the record could not be read.
 */
export function updateSlots(change: (slots: Slots) => boolean): boolean {
  const slots = readSlots();
  if (!slots) return false;
  if (change(slots)) writeSlots(slots);
  return true;
}
