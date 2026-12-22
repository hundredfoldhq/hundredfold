/**
 * Just enough of a source map reader to answer one question: where in the original file did this generated position
 * come from. esbuild's transform strips types, and the type annotation of a server function's input is only in the
 * original text (research R1a).
 */

export interface MapSegment {
  /** Column in the generated line. */
  column: number;
  /** Zero-based line and column in the original file. */
  originalLine: number;
  originalColumn: number;
}

export type DecodedMap = MapSegment[][];

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** One variable-length quantity at `at`, and where the next begins. */
function readVlq(text: string, at: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let i = at;
  for (;;) {
    const digit = BASE64.indexOf(text[i++] ?? "A");
    result += (digit & 31) << shift;
    if ((digit & 32) === 0) break;
    shift += 5;
  }
  return { value: result & 1 ? -(result >> 1) : result >> 1, next: i };
}

/** The `mappings` string of a version 3 map, one array of segments per generated line. */
export function decodeMappings(mappings: string): DecodedMap {
  const lines: DecodedMap = [];
  let originalLine = 0;
  let originalColumn = 0;
  for (const encodedLine of mappings.split(";")) {
    const segments: MapSegment[] = [];
    let column = 0;
    for (const encoded of encodedLine.split(",")) {
      if (!encoded) continue;
      const fields: number[] = [];
      for (let at = 0; at < encoded.length; ) {
        const { value, next } = readVlq(encoded, at);
        fields.push(value);
        at = next;
      }
      column += fields[0] ?? 0;
      if (fields.length < 4) continue;
      originalLine += fields[2]!;
      originalColumn += fields[3]!;
      segments.push({ column, originalLine, originalColumn });
    }
    lines.push(segments);
  }
  return lines;
}

/** The original position of the segment that starts exactly at a generated position, or null: a position between
 *  segments would be a guess. */
export function originalAt(map: DecodedMap, line: number, column: number): { line: number; column: number } | null {
  const hit = map[line]?.find((segment) => segment.column === column);
  return hit ? { line: hit.originalLine, column: hit.originalColumn } : null;
}
