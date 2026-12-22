import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveBin } from "../shared/resolve-bin.js";

/** GNU tar, as on Linux, or libarchive's bsdtar, as on macOS and Windows: they differ in what backup relies on. */
export function isGnuTar(): boolean {
  const version = spawnSync(resolveBin("tar"), ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return version.stdout?.includes("GNU tar") === true;
}

/** tar's messages in English, so they can be read, without changing how it reads file names. */
export function tarEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { LC_ALL, ...rest } = env;
  return { ...rest, ...(LC_ALL ? { LC_CTYPE: LC_ALL } : {}), LC_MESSAGES: "C", LANGUAGE: "" };
}

function statOf(root: string, name: string): fs.Stats | undefined {
  return fs.statSync(path.resolve(root, name), { throwIfNoEntry: false });
}

/**
 * GNU tar exits 1 when a running instance changes the tree under it: a file it
 * had listed is gone, as a temp file renamed into place is, or a folder gained or
 * lost one. Every file in the archive is still whole, so neither fails it. A file
 * that is still there and changed while being read does.
 */
export function onlyLiveChanges(root: string, stderr: string): boolean {
  return stderr.trim().split("\n").every((line) => {
    if (/tar: .+: File removed before we read it$/.test(line)) return true;
    const name = /tar: (.+): file changed as we read it$/.exec(line)?.[1];
    if (name === undefined) return false;
    const found = statOf(root, name);
    return found === undefined || found.isDirectory();
  });
}
