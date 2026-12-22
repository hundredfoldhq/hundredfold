import fs from "node:fs";
import path from "node:path";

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
    // `wx` refuses a file that appeared since the check above.
    fs.writeFileSync(file, content, { encoding: "utf-8", flag: "wx" });
    this.undoSteps.push(() => fs.rmSync(file, { force: true }));
    this.added.push(relative);
  }

  /** Swap in a new version of a file the caller has read and extended. */
  replace(relative: string, content: string, entries: string[]): void {
    const file = path.join(this.home, relative);
    const before = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    this.makeFolder(path.dirname(file));
    const draft = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(draft, content, "utf-8");
    fs.renameSync(draft, file);
    this.undoSteps.push(() => (before ? fs.writeFileSync(file, before) : fs.rmSync(file, { force: true })));
    this.added.push(...entries);
  }

  undo(): void {
    for (const step of this.undoSteps.splice(0).reverse()) step();
  }

  /** Make a folder, and on undo remove the ones that did not exist before. Everything in them is ours by then. */
  private makeFolder(dir: string): void {
    const firstMade = fs.mkdirSync(dir, { recursive: true });
    if (firstMade) this.undoSteps.push(() => fs.rmSync(firstMade, { recursive: true, force: true }));
  }
}
