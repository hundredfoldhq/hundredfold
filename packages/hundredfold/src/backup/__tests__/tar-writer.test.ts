import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ending, memberHeader, padding, type Member, type TarForm } from "../tar-writer.js";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-tar-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const about = { uid: 0, gid: 0, mtime: 1_700_000_000 };

function archive(form: TarForm, members: (Pick<Member, "type" | "mode"> & { name: string; contents?: string; target?: string })[]): string {
  const blocks = members.flatMap(({ name, contents = "", target, ...rest }) => {
    const body = Buffer.from(contents);
    return [memberHeader({ ...about, ...rest, name: Buffer.from(name), size: body.length, ...(target ? { target: Buffer.from(target) } : {}) }, form), body, padding(body.length)];
  });
  const file = path.join(root, `${form}.tar`);
  const whole = Buffer.concat(blocks);
  fs.writeFileSync(file, Buffer.concat([whole, ending(whole.length)]));
  return file;
}

// The installed tar is what reads these back, so it is the judge of both forms.
it.each(["gnu", "pax"] as const)("writes %s archives the installed tar unpacks", (form) => {
  const long = `./folder/${"n".repeat(140)}`;
  const file = archive(form, [
    { name: "./folder/", type: "folder", mode: 0o755 },
    { name: "./folder/plain.txt", type: "file", mode: 0o640, contents: "plain" },
    { name: "./folder/empty", type: "file", mode: 0o600 },
    { name: "./folder/r\u00e9sum\u00e9.md", type: "file", mode: 0o600, contents: "accented" },
    { name: long, type: "file", mode: 0o600, contents: "x".repeat(512) },
    { name: "./folder/link", type: "link", mode: 0o777, target: "plain.txt" },
  ]);
  const out = path.join(root, "out");
  fs.mkdirSync(out);

  const printed = execFileSync("tar", ["-x", "-p", "-f", file, "-C", out], { encoding: "utf8", stdio: "pipe" });

  expect(printed).toBe("");
  const read = (name: string) => fs.readFileSync(path.join(out, name), "utf8");
  expect([read("folder/plain.txt"), read("folder/empty"), read("folder/r\u00e9sum\u00e9.md"), read(long)]).toEqual(["plain", "", "accented", "x".repeat(512)]);
  expect(fs.statSync(path.join(out, "folder/plain.txt")).mtimeMs).toBe(about.mtime * 1000);
  if (process.platform !== "win32") {
    expect(fs.readlinkSync(path.join(out, "folder/link"))).toBe("plain.txt");
    expect(fs.statSync(path.join(out, "folder/plain.txt")).mode & 0o777).toBe(0o640);
  }
});

it("writes sizes and owners too large for an octal field in the binary form", () => {
  const block = memberHeader({ name: Buffer.from("./big"), type: "file", mode: 0o600, uid: 5_000_000, gid: 0, size: 9 * 1024 ** 3, mtime: 0 }, "gnu");
  const number = (at: number, length: number) => block.subarray(at + 1, at + length).reduce((total, byte) => total * 256 + byte, 0);

  expect([block[124], number(124, 12)]).toEqual([0x80, 9 * 1024 ** 3]);
  expect([block[108], number(108, 8)]).toEqual([0x80, 5_000_000]);
});
