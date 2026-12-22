import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { below, errorCode, listFolder, onDisk, shown, type HeldPath } from "./names.js";

/** What a restore keeps its working files in: one in the home, and one in each folder on another disk that it writes to. */
export const WORK_PREFIX = ".restore-";
/** Inside one: everything taken out of the home, at the path it had there. */
export const REPLACED_FOLDER = "replaced";
/** Inside the one in the home: where the others are, a JSON string to a line, so that a restore cut off is found whole. */
const OTHERS_FILE = "other-folders";

/** The folders of working files a restore had made elsewhere, given the one it had in the home. */
export function otherWorks(work: string): Buffer[] {
  const list = path.join(work, OTHERS_FILE);
  if (!fs.existsSync(list)) return [];
  const lines = fs.readFileSync(list, "utf8").split("\n").filter(Boolean);
  return lines.map((line) => Buffer.from(JSON.parse(line) as string, "latin1")).filter((folder) => fs.existsSync(folder));
}

const lstat = (target: Buffer): fs.Stats | undefined => fs.lstatSync(target, { throwIfNoEntry: false });
const isOtherDisk = (error: unknown): boolean => errorCode(error) === "EXDEV";
const parentOf = (relative: HeldPath): HeldPath => relative.split("/").slice(0, -1).join("/");

/** Copies with every mode and time, folders' too, which `cpSync` leaves to the umask. */
function copyTree(source: Buffer, destination: Buffer): void {
  const stats = fs.lstatSync(source);
  if (stats.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(source, { encoding: "buffer" }), destination);
    return;
  }
  if (stats.isDirectory()) {
    fs.mkdirSync(destination, { mode: 0o700 });
    for (const { name } of listFolder(source)) copyTree(onDisk(source, name), onDisk(destination, name));
  } else {
    fs.copyFileSync(source, destination);
  }
  fs.chmodSync(destination, stats.mode);
  fs.utimesSync(destination, stats.atime, stats.mtime);
}

/** A folder can only be moved elsewhere while its owner may write to it. */
function renameFolderOrFile(source: Buffer, destination: Buffer): void {
  const stats = fs.lstatSync(source);
  const locked = stats.isDirectory() && (stats.mode & 0o200) === 0;
  if (locked) fs.chmodSync(source, stats.mode | 0o700);
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if (locked) fs.chmodSync(source, stats.mode);
    throw error;
  }
  if (locked) fs.chmodSync(destination, stats.mode);
}

/**
 * Changes to a home that can all be taken back. Nothing is deleted: what is in the way is moved aside, and what comes
 * in is moved in, so each step has a step that undoes it, and what was replaced goes only once everything is in place.
 */
export class Changes {
  readonly #home: string;
  readonly #undo: { what: HeldPath; run: () => void }[] = [];
  readonly #works: Map<HeldPath, Buffer>;

  constructor(home: string, work: string) {
    this.#home = home;
    this.#works = new Map([["", Buffer.from(work)]]);
  }

  /** Every folder of working files, to be removed once the restore is over. */
  get works(): Buffer[] {
    return [...this.#works.values()];
  }

  /** On the same disk as `folder`, which the home's own may not be. */
  #workIn(folder: HeldPath): Buffer {
    const existing = this.#works.get(folder);
    if (existing) return existing;
    const made = onDisk(this.#home, below(folder, WORK_PREFIX + crypto.randomUUID()));
    // Written down first: after a hard kill nothing else says where it is.
    fs.appendFileSync(onDisk(this.#workIn(""), OTHERS_FILE), `${JSON.stringify(made.toString("latin1"))}\n`);
    fs.mkdirSync(made, { mode: 0o700 });
    this.#works.set(folder, made);
    return made;
  }

  /** Runs `act` in the home's work folder, or if that is on another disk in one beside `relative`. */
  #onSameDisk(relative: HeldPath, act: (work: Buffer) => void): void {
    try {
      act(this.#workIn(""));
    } catch (error) {
      if (!isOtherDisk(error)) throw error;
      act(this.#workIn(parentOf(relative)));
    }
  }

  /** Moves what is at `relative`, if anything, out of the way. */
  setAside(relative: HeldPath): void {
    const target = onDisk(this.#home, relative);
    if (!lstat(target)) return;
    this.#onSameDisk(relative, (work) => {
      const kept = onDisk(work, below(REPLACED_FOLDER, relative));
      fs.mkdirSync(onDisk(work, below(REPLACED_FOLDER, parentOf(relative))), { recursive: true, mode: 0o700 });
      renameFolderOrFile(target, kept);
      this.#undo.push({ what: relative, run: () => renameFolderOrFile(kept, target) });
    });
  }

  /** Moves `source` to `relative`, setting aside what is there. */
  bring(source: Buffer, relative: HeldPath): void {
    this.setAside(relative);
    const target = onDisk(this.#home, relative);
    let from = source;
    try {
      renameFolderOrFile(from, target);
    } catch (error) {
      if (!isOtherDisk(error)) throw error;
      // Copied beside the target first: a disk that fills up has then changed nothing.
      from = onDisk(this.#workIn(parentOf(relative)), `incoming-${this.#undo.length}`);
      copyTree(source, from);
      renameFolderOrFile(from, target);
    }
    this.#undo.push({ what: relative, run: () => renameFolderOrFile(target, from) });
  }

  makeFolder(relative: HeldPath, mode: number): void {
    const target = onDisk(this.#home, relative);
    if (fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) return;
    fs.mkdirSync(target, { mode });
    this.#undo.push({ what: relative, run: () => fs.rmdirSync(target) });
  }

  /** On a folder that belongs to someone else, as one linked to can, the mode is theirs and stays. */
  setMode(relative: HeldPath, mode: number): void {
    const target = onDisk(this.#home, relative);
    const current = fs.statSync(target).mode;
    if ((current & 0o7777) === (mode & 0o7777)) return;
    try {
      fs.chmodSync(target, mode);
    } catch (error) {
      if (errorCode(error) === "EPERM") return;
      throw error;
    }
    this.#undo.push({ what: relative, run: () => fs.chmodSync(target, current) });
  }

  /** Takes every change back, the last one first. Returns what could not be. */
  undoAll(): string[] {
    const stuck = new Set<string>();
    for (const { what, run } of this.#undo.splice(0).reverse()) {
      try {
        run();
      } catch {
        stuck.add(shown(what));
      }
    }
    return [...stuck];
  }
}

/** Lets the owner into every folder below, so that what is in them can be deleted. */
function unlock(folder: Buffer): void {
  try {
    fs.chmodSync(folder, 0o700);
    for (const entry of listFolder(folder)) if (entry.isDirectory()) unlock(onDisk(folder, entry.name));
  } catch { /* someone else's: it stays, and is named */ }
}

/** Deletes folders of working files. Returns the ones that could not be, which never changes how the restore went. */
export function dispose(works: readonly Buffer[]): string[] {
  return works.filter((work) => {
    try {
      unlock(work);
      fs.rmSync(work, { recursive: true, force: true });
      return false;
    } catch {
      return true;
    }
  }).map((work) => work.toString("utf8"));
}
