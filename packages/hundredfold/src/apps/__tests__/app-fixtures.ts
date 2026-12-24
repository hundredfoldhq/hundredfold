import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Write an app folder of `files` (relative path -> text) into a fresh temp directory. */
export function writeApp(id: string, files: Record<string, string>): { id: string; dir: string; entry: string; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-"));
  const dir = path.join(root, id);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const entryName = ["app.tsx", "app.ts", "app.jsx", "app.js"].find((name) => name in files) ?? "app.tsx";
  return { id, dir, entry: path.join(dir, entryName), root };
}

export function removeApp(app: { root: string }): void {
  fs.rmSync(app.root, { recursive: true, force: true });
}

/** Write one more file under the temp root, beside the app folder rather than inside it. */
export function writeBeside(app: { root: string }, relative: string, text: string): string {
  const file = path.join(app.root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
