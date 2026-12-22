import fs from "node:fs";

/**
 * A file name on Linux is bytes, not text, and one that is not UTF-8 cannot be opened by the string Node decodes
 * it to. So below the home a path is held as a string with one character for each byte, `/` between names: every
 * name survives, and names in the coverage tables, which are ASCII, compare as they are.
 */
export type HeldPath = string;

export const held = (text: string): HeldPath => Buffer.from(text, "utf8").toString("latin1");

/** For a person, or a manifest. */
export const shown = (name: HeldPath): string => Buffer.from(name, "latin1").toString("utf8");

/** What to hand to `fs`. */
export function onDisk(folder: string | Buffer, name: HeldPath = ""): Buffer {
  const base = Buffer.from(folder as string);
  return name ? Buffer.concat([base, Buffer.from(`/${name}`, "latin1")]) : base;
}

export const below = (folder: HeldPath, name: HeldPath): HeldPath => (folder ? `${folder}/${name}` : name);

/** The entries of a folder, with names as {@link HeldPath}. */
export function listFolder(folder: Buffer): fs.Dirent[] {
  return fs.readdirSync(folder, { encoding: "latin1", withFileTypes: true });
}

export const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";

/** Removed since it was listed, or a folder above it was. */
export const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes(errorCode(error));

export function reasonOf(error: unknown): string {
  if (["EACCES", "EPERM"].includes(errorCode(error))) return "permission denied";
  return error instanceof Error ? error.message : String(error);
}
