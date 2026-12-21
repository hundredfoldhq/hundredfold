import fs from "node:fs";
import path from "node:path";
import { CLAUDE_LIMITS_DIR } from "./paths.js";

/**
 * The context window of each Claude model a session has run on, as the CLI itself reported it to the status line
 * (`context_window.context_window_size` beside the `model` it belongs to). The CLI's model list states no window, and
 * none is made up: a model no session has run on yet has none, and the context meter shows its size alone.
 * The newest snapshot of a model wins. A `[1m]` variant is its own thing and is left out.
 */
export function learnedClaudeContextWindows(dir: string = CLAUDE_LIMITS_DIR): Map<string, number> {
  const windows = new Map<string, number>();
  let files: Array<{ file: string; mtimeMs: number }>;
  try {
    files = fs.readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(dir, name))
      .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
  } catch {
    return windows;
  }
  for (const { file } of files) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
      const { id, size } = modelAndWindow(parsed);
      if (id !== undefined && size !== undefined) windows.set(id, size);
    } catch { /* a snapshot being written, or not ours */ }
  }
  return windows;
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
