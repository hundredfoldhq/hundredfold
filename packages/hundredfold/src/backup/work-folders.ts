import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { onDisk, reasonOf, type HeldPath } from "./names.js";

/**
 * Where a restore keeps its working files: one folder in the home, and one in each folder on another disk that it
 * writes to. A restore that is killed leaves them, so the one in the home says whose it is and where the others are.
 */
const WORK_NAME = /^\.restore-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Inside one: everything taken out of the home, at the path it had there. */
export const REPLACED_FOLDER = "replaced";
/** Inside one: the snapshot as it was unpacked. */
export const UNPACKED_FOLDER = "tree";
const MARKER_FILE = "restore.json";
/** The others, as paths below the home, a JSON string to a line. */
const OTHERS_FILE = "other-folders";
/** What says whose a folder is and where the others are, so the last of it to be deleted. */
export const RECORDS: ReadonlySet<string> = new Set([MARKER_FILE, OTHERS_FILE]);

export const workName = (): string => `.restore-${crypto.randomUUID()}`;
export const isWorkName = (name: string): boolean => WORK_NAME.test(name);

/** The home's own. */
export function makeWork(home: string): string {
  const work = path.join(home, workName());
  fs.mkdirSync(work, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(work, MARKER_FILE), JSON.stringify({ madeBy: "hundredfold backup restore", pid: process.pid }), { mode: 0o600 });
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true });
    throw error;
  }
  return work;
}

/** Written before `other` is made: after a hard kill nothing else says where it is. */
export function recordOther(work: Buffer, other: HeldPath): void {
  fs.appendFileSync(onDisk(work, OTHERS_FILE), `${JSON.stringify(other)}\n`);
}

/** A line cut off by a kill is of a folder that was never made. */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Only what can be a restore's: these get deleted, and the list is a file like any other. */
function isWorkPath(other: unknown): other is HeldPath {
  return typeof other === "string" && !other.startsWith("/") && path.posix.normalize(other) === other
    && !other.startsWith("../") && WORK_NAME.test(path.posix.basename(other));
}

function otherWorks(home: string, work: string): Buffer[] {
  const list = path.join(work, OTHERS_FILE);
  if (!fs.existsSync(list)) return [];
  return fs.readFileSync(list, "utf8").split("\n").map(parseLine).filter(isWorkPath)
    .map((other) => onDisk(home, other))
    .filter((folder) => fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory());
}

/** Whose a folder is: a restore's, by its process, 0 for one killed before it could say. `unknown` looks like one's, but does not say. */
function madeBy(work: string): number | "unknown" | undefined {
  if (!WORK_NAME.test(path.basename(work)) || !fs.lstatSync(work).isDirectory()) return undefined;
  const inside = contentsOf(work);
  if (inside.length === 0) return 0;
  if (inside.includes(MARKER_FILE)) {
    const { pid } = (parseLine(fs.readFileSync(path.join(work, MARKER_FILE), "utf8")) ?? {}) as { pid?: unknown };
    if (typeof pid === "number") return pid;
  }
  return inside.includes(REPLACED_FOLDER) || inside.includes(UNPACKED_FOLDER) ? "unknown" : undefined;
}

function contentsOf(work: string): string[] {
  try {
    return fs.readdirSync(work);
  } catch (error) {
    throw new Error(`${work} looks like an earlier restore's and cannot be opened (${reasonOf(error)}): move it aside and try again`, { cause: error });
  }
}

function isAlive(pid: number): boolean {
  if (pid === 0 || pid === process.pid) return false; // Its number may have come round again, as in a container.
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface EarlierRestores {
  /** Names in the home that are not a restore's. */
  others: string[];
  /** Holding, or that may hold, what a restore that was cut off had replaced. */
  holding: Buffer[];
  /** Holding only what it had unpacked. */
  unpacked: Buffer[];
  /** One that is still going. */
  running?: { work: string; pid: number };
}

/** What earlier restores left in the home. Only looks. */
export function findEarlier(home: string, active: ReadonlySet<string>): EarlierRestores {
  const found: EarlierRestores = { others: [], holding: [], unpacked: [] };
  if (!fs.existsSync(home)) return found;
  for (const name of fs.readdirSync(home)) {
    const work = path.join(home, name);
    const pid = madeBy(work);
    if (pid === undefined) {
      found.others.push(name);
      continue;
    }
    if (pid === "unknown") {
      found.holding.push(Buffer.from(work)); // Named, and never deleted.
      continue;
    }
    if (active.has(work) || isAlive(pid)) found.running = { work, pid };
    for (const folder of [Buffer.from(work), ...otherWorks(home, work)]) {
      (fs.existsSync(onDisk(folder, REPLACED_FOLDER)) ? found.holding : found.unpacked).push(folder);
    }
  }
  return found;
}
