import fs from "node:fs";
import path from "node:path";
import type { PersonaReader } from "../calendar/privacy/persona-reader.js";

/**
 * Whether reading `rel` (a path inside the instance `home`) would hand over the file of an employee whose persona the reader may
 * not read. An employee's file is `org/<department>/<name>.yaml`. The path is judged where it resolves, not as it is written: a
 * link into `org/`, or a differently cased `Org/` on a disk that ignores case, is the same file. The employee is named by the
 * file's own `name:` as well as by its file name, so a file renamed by hand is still known. `head` is the start of the file.
 */
export function readsUnreadablePersona(home: string, rel: string, head: string, mayReadPersona: PersonaReader): boolean {
  const segments = resolvedSegments(home, rel);
  const file = segments[segments.length - 1] ?? "";
  if (segments[0] !== "org" || !/\.ya?ml$/i.test(file)) return false;
  const named = /^name:\s*["']?([^"'\s#]+)/m.exec(head)?.[1];
  const names = [file.replace(/\.ya?ml$/i, ""), ...(named ? [named] : [])];
  return names.some((name) => !mayReadPersona(name));
}

/** The path below `home` the file really is at, as the disk spells it; the path as given when it cannot be resolved. */
function resolvedSegments(home: string, rel: string): string[] {
  try {
    const real = fs.realpathSync.native(path.join(home, rel));
    return path.relative(fs.realpathSync.native(home), real).split(path.sep);
  } catch {
    return rel.split("/");
  }
}
