import type { PersonaReader } from "../calendar/privacy/persona-reader.js";

/**
 * Whether reading `rel` (a path inside the instance) would hand over the file of an employee whose persona the reader may not
 * read. An employee's file is `org/<department>/<name>.yaml`; the employee is named by the file's own `name:` as well as by
 * its file name, so a file renamed by hand is still known. `head` is the start of the file (what carries `name:`).
 */
export function readsUnreadablePersona(rel: string, head: string, mayReadPersona: PersonaReader): boolean {
  const segments = rel.split("/");
  const file = segments[segments.length - 1] ?? "";
  if (segments[0] !== "org" || !/\.ya?ml$/i.test(file)) return false;
  const named = /^name:\s*["']?([^"'\s#]+)/m.exec(head)?.[1];
  const names = [file.replace(/\.ya?ml$/i, ""), ...(named ? [named] : [])];
  return names.some((name) => !mayReadPersona(name));
}
