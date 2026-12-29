import fs from "node:fs";
import path from "node:path";
import { CLAUDE_LIMITS_DIR } from "./paths.js";

/**
 * The context window of each Claude model a session has run on, as the CLI itself reported it to the status line
 * (`context_window.context_window_size` beside the `model` it belongs to). The CLI's model list states no window, and
 * none is made up: a model no session has run on yet has none, and the context meter shows its size alone.
 * The newest snapshot of a model wins. A `[1m]` variant is its own thing and is left out.
 *
 * There is one snapshot per session and nothing prunes them, so a file is parsed again only when its mtime changed.
 */
export function learnedClaudeContextWindows(dir: string = CLAUDE_LIMITS_DIR): Map<string, number> {
  const windows = new Map<string, number>();
  let files: Array<{ file: string; mtimeMs: number }>;
  try {
    files = fs.readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(dir, name))
      .flatMap((file) => {
        try { return [{ file, mtimeMs: fs.statSync(file).mtimeMs }]; } catch { return []; }
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
  } catch {
    return windows;
  }
  const seen = new Set<string>();
  for (const { file, mtimeMs } of files) {
    seen.add(file);
    const { id, size } = parsedSnapshot(file, mtimeMs);
    if (id !== undefined && size !== undefined) windows.set(id, size);
  }
  for (const file of parsedSnapshots.keys()) {
    if (path.dirname(file) === dir && !seen.has(file)) parsedSnapshots.delete(file);
  }
  return windows;
}

/** What each snapshot file named, by path, as of the mtime it had when it was parsed. */
const parsedSnapshots = new Map<string, { mtimeMs: number; id?: string; size?: number }>();

function parsedSnapshot(file: string, mtimeMs: number): { id?: string; size?: number } {
  const kept = parsedSnapshots.get(file);
  if (kept && kept.mtimeMs === mtimeMs) return kept;
  try {
    const parsed = { mtimeMs, ...modelAndWindow(JSON.parse(fs.readFileSync(file, "utf-8"))) };
    parsedSnapshots.set(file, parsed);
    return parsed;
  } catch {
    // A snapshot being written, or not ours: not remembered, so it is read again next time.
    return {};
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The model id a snapshot names (a string, or `{ id }`), or undefined for none or an extended variant. */
function snapshotModelId(model: unknown): string | undefined {
  const raw = isObject(model) ? model.id : model;
  const id = typeof raw === "string" ? raw.trim() : "";
  return id !== "" && !/\[1m\]$/i.test(id) ? id : undefined;
}

function modelAndWindow(parsed: unknown): { id?: string; size?: number } {
  if (!isObject(parsed)) return {};
  const size = isObject(parsed.context_window) ? parsed.context_window.context_window_size : undefined;
  return {
    id: snapshotModelId(parsed.model),
    size: typeof size === "number" && Number.isFinite(size) && size > 0 ? size : undefined,
  };
}
