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

export interface Listed {
  name: HeldPath;
  isFolder: boolean;
  isFile: boolean;
  /** Why it could not be told what it is. */
  error?: unknown;
}

/**
 * What is in a folder. Each entry is looked at here rather than by `readdir`: where the disk does not say what kind an
 * entry is, Node looks too, but gives up on the whole folder when one is removed meanwhile.
 */
export function listFolder(folder: Buffer): Listed[] {
  return fs.readdirSync(folder, { encoding: "buffer" }).flatMap((bytes) => {
    const name = bytes.toString("latin1");
    try {
      const stats = fs.lstatSync(onDisk(folder, name), { throwIfNoEntry: false });
      return stats ? [{ name, isFolder: stats.isDirectory(), isFile: stats.isFile() }] : [];
    } catch (error) {
      return [{ name, isFolder: false, isFile: false, error }];
    }
  });
}

export const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";

/** Removed since it was listed, or a folder above it was. */
export const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes(errorCode(error));

export function reasonOf(error: unknown): string {
  if (["EACCES", "EPERM"].includes(errorCode(error))) return "permission denied";
  return error instanceof Error ? error.message : String(error);
}
