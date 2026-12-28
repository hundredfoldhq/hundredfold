import fs from "node:fs";
import path from "node:path";
import { below, errorCode, listFolder, onDisk, shown, type HeldPath } from "./names.js";
import { leadsThere, markLinkedFolder, type LinkedEntry } from "./old-links.js";
import { RECORDS, recordOther, REPLACED_FOLDER, workName } from "./work-folders.js";
import { CREDENTIAL_DIR_MARKER } from "../shared/credential-dir.js";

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

/** A folder can only be moved elsewhere while its owner may write to it. `moved` is told as soon as it is, before its mode is put back. */
function relocate(source: Buffer, destination: Buffer, moved: (mode: number | undefined) => void = () => undefined): void {
  const stats = fs.lstatSync(source);
  const locked = stats.isDirectory() && (stats.mode & 0o200) === 0;
  if (locked) fs.chmodSync(source, stats.mode | 0o700);
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if (locked) fs.chmodSync(source, stats.mode);
    throw error;
  }
  moved(stats.isDirectory() ? stats.mode : undefined);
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
    const name = below(folder, workName());
    const made = onDisk(this.#home, name);
    recordOther(this.#workIn(""), name);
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
      this.#move(target, kept, relative);
    });
  }

  /** Moves one way, and notes how to move back. */
  #move(from: Buffer, to: Buffer, what: HeldPath): void {
    relocate(from, to, (mode) => {
      this.#undo.push({ what, run: () => {
        relocate(to, from);
        if (mode !== undefined && fs.lstatSync(from).mode !== mode) fs.chmodSync(from, mode);
      } });
    });
  }

  /** Moves `source` to `relative`, setting aside what is there. */
  bring(source: Buffer, relative: HeldPath): void {
    this.setAside(relative);
    const target = onDisk(this.#home, relative);
    try {
      this.#move(source, target, relative);
    } catch (error) {
      if (!isOtherDisk(error)) throw error;
      // Copied beside the target first: a disk that fills up has then changed nothing.
      const copy = onDisk(this.#workIn(parentOf(relative)), `incoming-${this.#undo.length}`);
      copyTree(source, copy);
      this.#move(copy, target, relative);
    }
  }

  /** Keeps the folder a link points at out of file reads, before the link is moved away. If the link can't be put back, the mark stays. */
  keepRefused(link: LinkedEntry): void {
    if (!markLinkedFolder(link, this.#home)) return;
    const marker = path.join(link.target, CREDENTIAL_DIR_MARKER);
    this.#undo.push({ what: link.entry, run: () => { if (leadsThere(link, this.#home)) fs.rmSync(marker, { force: true }); } });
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
    for (const entry of listFolder(folder)) if (entry.isFolder) unlock(onDisk(folder, entry.name));
  } catch { /* someone else's: it stays, and is named */ }
}

/** The folder it is in may itself be one that cannot be written to, by the mode the restore just gave it. */
function removeWork(work: Buffer): void {
  unlock(work);
  const parent = Buffer.from(path.dirname(work.toString("latin1")), "latin1");
  const { mode } = fs.statSync(parent);
  const locked = (mode & 0o200) === 0;
  if (locked) fs.chmodSync(parent, mode | 0o700);
  try {
    // Cut off partway, what is left still says whose it is.
    for (const { name } of listFolder(work)) if (!RECORDS.has(name)) fs.rmSync(onDisk(work, name), { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  } finally {
    if (locked) fs.chmodSync(parent, mode);
  }
}

/** Deletes folders of working files. Returns the ones that could not be, which never changes how the restore went. */
export function dispose(works: readonly Buffer[]): string[] {
  // The home's own comes first, and names the others: it goes last.
  for (const work of [...works].reverse()) {
    try {
      removeWork(work);
    } catch { /* named below */ }
  }
  return works.filter((work) => fs.existsSync(work)).map((work) => work.toString("utf8"));
}
