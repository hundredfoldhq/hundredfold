import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";

/** Writes a team's files into a home, never over one that exists, and remembers enough to take them out again. */
export class InstallLedger {
  readonly added: string[] = [];
  readonly skipped: string[] = [];
  private readonly undoSteps: (() => void)[] = [];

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
   * Swap in a new version of a file the caller has read and extended. This has to be the last change of an install: the old
   * version is gone once it is made, so `undo` does not bring it back.
   */
  replace(relative: string, content: string, entries: string[]): void {
    const file = path.join(this.home, relative);
    this.makeFolder(path.dirname(file));
    const draft = `${file}.tmp-${process.pid}`;
    this.fill(draft, fs.openSync(draft, "w"), content);
    fs.renameSync(draft, file);
    this.added.push(...entries);
  }

  undo(): void {
    for (const step of this.undoSteps.splice(0).reverse()) {
      try {
        step();
      } catch (error) {
        // One file that will not go must not keep the rest.
        logger.warn(`Could not take out part of a starter team: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Write a file that was just opened. The undo step comes first, because a full disk fails here with the file already made. */
  private fill(file: string, descriptor: number, content: string): void {
    this.undoSteps.push(() => fs.rmSync(file, { force: true }));
    try {
      fs.writeFileSync(descriptor, content, "utf-8");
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
