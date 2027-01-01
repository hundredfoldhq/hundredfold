// Either a whole quoted string (skipped), or a filename parameter and its value.
const TOKEN = /"(?:\\.|[^"\\])*"|(?:^|;)\s*filename=(?:"((?:\\.|[^"\\])*)"|(?!")([^ ;]*))/gi;

/** The `filename=` parameter of a Content-Disposition header value, if it has one. */
export function filenameFromDisposition(header: string): string | undefined {
  for (const [, quoted, bare] of header.matchAll(TOKEN)) {
    if (quoted !== undefined) return quoted.replace(/\\(["\\])/g, '$1');
    if (bare !== undefined) return bare;
  }
  return undefined;
}
