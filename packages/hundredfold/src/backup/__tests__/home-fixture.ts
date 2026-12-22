import fs from "node:fs";
import path from "node:path";

/** Writes each file under `home`, making its folders. */
export function writeFiles(home: string, files: Record<string, string>): void {
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(home, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

/** Every file and link under `home`, with its mode and what it holds, keyed by relative path. */
export function inventory(home: string, relative = "", found: Record<string, string> = {}): Record<string, string> {
  for (const entry of fs.readdirSync(path.join(home, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    const full = path.join(home, child);
    if (entry.isSymbolicLink()) found[child] = `link ${fs.readlinkSync(full)}`;
    else if (entry.isDirectory()) inventory(home, child, found);
    else found[child] = `${(fs.statSync(full).mode & 0o777).toString(8)} ${fs.readFileSync(full, "base64")}`;
  }
  return found;
}
