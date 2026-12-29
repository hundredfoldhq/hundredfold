import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_WHOLE_BYTES, readLarge, readSettled } from "../read-file.js";

let root: string;
let descriptor: number;
let file: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-read-"));
  file = path.join(root, "file");
  fs.writeFileSync(file, "");
  descriptor = fs.openSync(file, "r");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.closeSync(descriptor);
  fs.rmSync(root, { recursive: true, force: true });
});

/** Something that changes the file between any two looks: `states[n]` is what the nth reading finds. */
function rewriting(states: string[]): void {
  const real = fs.fstatSync;
  let looks = 0;
  vi.spyOn(fs, "fstatSync").mockImplementation(((...args: Parameters<typeof fs.fstatSync>) => {
    // The looks come in pairs, before and after a reading.
    if (looks % 2 === 0) fs.writeFileSync(file, states[looks / 2]!);
    else fs.utimesSync(file, new Date(), new Date(Date.now() + looks * 1000));
    looks += 1;
    return real(...args);
  }) as typeof fs.fstatSync);
}

describe("reading a file that never holds still", () => {
  it.each([
    ["only grew", ["a", "ab", "abc", "abcd", "abcde"], "abcde", true],
    ["was rewritten, then grew", ["zz", "a", "ab", "abc", "abcd"], "abcd", false],
    ["was empty at first", ["", "ab", "abc", "abcd", "abcde"], "abcde", false],
    ["was emptied and is half written", ["aaaa", "bbbb", "cccc", "", '{"half'], '{"half', false],
  ])("says whether what it read is whole when the file %s", async (_what, states, contents, settled) => {
    rewriting(states);

    const read = await readSettled(descriptor);

    expect([read?.contents.toString(), read?.settled]).toEqual([contents, settled]);
  });

  it("leaves a file that grows past what is read whole to be read as a large one", async () => {
    fs.writeFileSync(file, "a".repeat(1024));
    const real = fs.readSync;
    vi.spyOn(fs, "readSync").mockImplementationOnce(((...args: Parameters<typeof fs.readSync>) => {
      const read = real(...args);
      fs.truncateSync(file, READ_WHOLE_BYTES + 5);
      return read;
    }) as typeof fs.readSync);

    expect(await readSettled(descriptor)).toBeUndefined();

    const { size, chunks } = readLarge(descriptor);
    let bytes = 0;
    let step = await chunks.next();
    for (; !step.done; step = await chunks.next()) bytes += step.value.length;
    expect([size, bytes, step.value]).toEqual([READ_WHOLE_BYTES + 5, READ_WHOLE_BYTES + 5, true]);
  });
});
