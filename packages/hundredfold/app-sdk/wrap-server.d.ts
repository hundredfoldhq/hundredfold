export interface WrappedEntry {
  /** The entry file's name, for example `app.tsx`. */
  entry: string
  /** The copy of the entry file to type-check in its place. */
  source: string
  /** A declaration file to type-check beside it. */
  declarations: { fileName: string; source: string }
  /** The line `export const server` is on, counted from 1. */
  serverLine: number
  /** Lines in the original; anything past it was added. */
  lineCount: number
}

export function wrapServerForCheck(source: string, entry?: string): WrappedEntry | null

export function unwrapDiagnostic<D extends { file?: string; line: number; column: number; message: string }>(
  diagnostic: D,
  wrapped: WrappedEntry,
): D
