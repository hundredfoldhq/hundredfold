import path from "node:path";
import * as acorn from "acorn";
import { transform } from "esbuild";
import { AppLoadError } from "./load-error.js";
import { decodeMappings, originalAt, type DecodedMap } from "./sourcemap.js";

/**
 * One source file after esbuild has removed its TypeScript and compiled its JSX, parsed. acorn reads plain JavaScript,
 * and esbuild's output is exactly that (research R1). Comments are kept so a doc comment can become a help line, and the
 * source map is kept so a type annotation can be found in the original text.
 */
export interface Stripped {
  /** Path relative to the app folder, as errors print it. */
  file: string;
  original: string;
  code: string;
  program: acorn.Program;
  comments: acorn.Comment[];
  map: DecodedMap;
  /** Offset of the start of each line of `code`, for turning a node offset into a line and column. */
  lineStarts: number[];
}

function loaderFor(file: string): "ts" | "tsx" | "jsx" {
  const ext = path.extname(file);
  if (ext === ".tsx") return "tsx";
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts";
  // JSX is allowed in plain .js too, as the plugin client half allowed it.
  return "jsx";
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

interface EsbuildFailure {
  errors?: Array<{ text: string; location?: { line: number; column: number } | null }>;
}

function failureFrom(err: unknown, file: string): AppLoadError {
  const first = (err as EsbuildFailure).errors?.[0];
  if (!first) return new AppLoadError(err instanceof Error ? err.message : String(err), { file });
  return new AppLoadError(first.text, first.location ? { file, line: first.location.line, column: first.location.column } : { file });
}

/** Strip and parse one file. Throws `AppLoadError` with the position of the first problem. */
export async function strip(original: string, file: string): Promise<Stripped> {
  let result;
  try {
    result = await transform(original, {
      loader: loaderFor(file),
      jsx: "automatic",
      // The dev runtime imports react/jsx-dev-runtime, which the page loader does not provide.
      jsxDev: false,
      format: "esm",
      target: "es2022",
      sourcefile: path.basename(file),
      sourcemap: "external",
      sourcesContent: false,
    });
  } catch (err) {
    throw failureFrom(err, file);
  }
  const comments: acorn.Comment[] = [];
  let program: acorn.Program;
  try {
    program = acorn.parse(result.code, { ecmaVersion: "latest", sourceType: "module", onComment: comments });
  } catch (err) {
    const at = (err as { loc?: { line: number; column: number } }).loc;
    throw new AppLoadError(err instanceof Error ? err.message : String(err), at ? { file, line: at.line, column: at.column } : { file });
  }
  const mappings = (JSON.parse(result.map) as { mappings: string }).mappings;
  return { file, original, code: result.code, program, comments, map: decodeMappings(mappings), lineStarts: lineStartsOf(result.code) };
}

/** Line (1-based) and column (0-based) of an offset in the stripped code. */
export function positionOf(stripped: Stripped, offset: number): { line: number; column: number } {
  let low = 0;
  let high = stripped.lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (stripped.lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - stripped.lineStarts[low]! };
}

/** Where an offset of the stripped code was in the file the person wrote, for an error to point at. Without a mapped
 *  position it names the file alone: a made-up line is worse than none. */
export function locate(stripped: Stripped, offset: number): { file: string; line?: number; column?: number } {
  const generated = positionOf(stripped, offset);
  const original = originalAt(stripped.map, generated.line - 1, generated.column);
  return original ? { file: stripped.file, line: original.line + 1, column: original.column } : { file: stripped.file };
}
