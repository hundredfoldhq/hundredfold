import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { onDisk } from "./names.js";

/**
 * Where a restore keeps its working files: one folder in the home, and one in each folder on another disk that it
 * writes to. A restore that is killed leaves them, so the one in the home says whose it is and where the others are.
 */
const WORK_NAME = /^\.restore-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Inside one: everything taken out of the home, at the path it had there. */
export const REPLACED_FOLDER = "replaced";
const MARKER_FILE = "restore.json";
/** The others, a JSON string to a line. */
const OTHERS_FILE = "other-folders";

export const workName = (): string => `.restore-${crypto.randomUUID()}`;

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
export function recordOther(work: Buffer, other: Buffer): void {
  fs.appendFileSync(onDisk(work, OTHERS_FILE), `${JSON.stringify(other.toString("latin1"))}\n`);
}

function otherWorks(work: string): Buffer[] {
  const list = path.join(work, OTHERS_FILE);
  if (!fs.existsSync(list)) return [];
  const lines = fs.readFileSync(list, "utf8").split("\n").filter(Boolean);
  return lines.map((line) => Buffer.from(JSON.parse(line) as string, "latin1")).filter((folder) => fs.existsSync(folder));
}

/** The process that made the folder, 0 for one killed before it could say, or undefined when it is not a restore's. */
function madeBy(work: string): number | undefined {
  if (!WORK_NAME.test(path.basename(work)) || !fs.lstatSync(work).isDirectory()) return undefined;
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(work, MARKER_FILE), "utf8")) as { pid?: unknown };
    return typeof pid === "number" ? pid : undefined;
  } catch {
    return fs.readdirSync(work).length === 0 ? 0 : undefined;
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
  /** Holding what a restore that was cut off had replaced. */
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
    if (active.has(work) || isAlive(pid)) found.running = { work, pid };
    for (const folder of [Buffer.from(work), ...otherWorks(work)]) {
      (fs.existsSync(onDisk(folder, REPLACED_FOLDER)) ? found.holding : found.unpacked).push(folder);
    }
  }
  return found;
}
