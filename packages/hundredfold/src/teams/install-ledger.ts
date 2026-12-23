import fs from "node:fs";
import path from "node:path";
import { linkTarget } from "../shared/config-document.js";
import { logger } from "../shared/logger.js";

/** Writes a team's files into a home, never over one that exists, and remembers enough to take everything back out. */
export class InstallLedger {
  readonly added: string[] = [];
  readonly skipped: string[] = [];
  private readonly undoSteps: (() => void)[] = [];
  /** Copies of the files `edit` changed, kept until the install is finished. */
  private readonly copies: string[] = [];

  constructor(readonly home: string) {}

  /** Whether anything is at this path. A dangling link counts: writing there would follow it. */
  has(relative: string): boolean {
    return fs.lstatSync(path.join(this.home, relative), { throwIfNoEntry: false }) !== undefined;
  }

  skip(entry: string): void {
    this.skipped.push(entry);
  }

  write(relative: string, content: string): void {
    if (this.has(relative)) return this.skip(relative);
    const file = path.join(this.home, relative);
    this.makeFolder(path.dirname(file));
    // `wx` refuses a file that appeared since the check above. Once it is open it is ours, whether or not the content fits.
    this.fill(file, fs.openSync(file, "wx"), content);
    this.added.push(relative);
  }

  /**
   * Change a file the home may already have. `change` gets its text (undefined when there is no file) and returns the new one.
   * Somebody else may save the same file meanwhile, a running gateway for one, so a version that is not the one read here is
   * never replaced: not by the edit, which fails instead, and not by `undo`, which leaves it. A symlink stays one.
   */
  edit(relative: string, change: (text: string | undefined) => string, entries: string[]): void {
    const file = linkTarget(path.join(this.home, relative));
    const before = readIfThere(file);
    const next = Buffer.from(change(before?.toString("utf-8")), "utf-8");
    this.makeFolder(path.dirname(file));
    // The copy is made while nothing has changed yet, so that putting it back is a rename, which a full disk still allows.
    const copy = before && this.copyOf(file);
    const draft = `${file}.tmp-${process.pid}`;
    this.fill(draft, fs.openSync(draft, "w", before ? fs.statSync(file).mode : undefined), next);
    if (!sameBytes(readIfThere(file), before)) throw new Error(`${relative} was changed by something else just now. Add the team again`);
    fs.renameSync(draft, file);
    this.undoSteps.push(() => {
      if (!sameBytes(readIfThere(file), next)) throw new Error(`${relative} has been changed since, so it was left as it is`);
      if (copy) fs.renameSync(copy, file);
      else fs.rmSync(file, { force: true });
    });
    this.added.push(...entries);
  }

  /** The install is complete: nothing will be undone any more. */
  finish(): void {
    this.undoSteps.length = 0;
    for (const copy of this.copies.splice(0)) attempt(() => fs.rmSync(copy, { force: true }));
  }

  undo(): void {
    // One file that will not go must not keep the rest.
    for (const step of this.undoSteps.splice(0).reverse()) attempt(step);
  }

  private copyOf(file: string): string {
    const copy = `${file}.before-${process.pid}`;
    this.undoSteps.push(() => fs.rmSync(copy, { force: true }));
    this.copies.push(copy);
    fs.copyFileSync(file, copy);
    fs.chmodSync(copy, fs.statSync(file).mode);
    return copy;
  }

  /** Write a file that was just opened. The undo step comes first, because a full disk fails here with the file already made. */
  private fill(file: string, descriptor: number, content: string | Buffer): void {
    this.undoSteps.push(() => fs.rmSync(file, { force: true }));
    try {
      fs.writeFileSync(descriptor, content);
    } finally {
      fs.closeSync(descriptor);
    }
  }

  /** Make a folder and its parents one at a time, so that undo knows which are new even when a later one fails. */
  private makeFolder(dir: string): void {
    if (fs.existsSync(dir)) return;
    this.makeFolder(path.dirname(dir));
    fs.mkdirSync(dir);
    this.undoSteps.push(() => fs.rmdirSync(dir));
  }
}

function attempt(step: () => void): void {
  try {
    step();
  } catch (error) {
    logger.warn(`Could not take out part of a starter team: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readIfThere(file: string): Buffer | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file) : undefined;
}

function sameBytes(a: Buffer | undefined, b: Buffer | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.equals(b);
}
