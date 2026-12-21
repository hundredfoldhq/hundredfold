export interface WrappedEntry {
  source: string
  /** The line `export const server` is on, counted from 1. */
  serverLine: number
  /** Lines in the original; anything past it was added. */
  lineCount: number
}

export function wrapServerForCheck(source: string, loader?: 'ts' | 'tsx' | 'js' | 'jsx'): WrappedEntry | null

export function unwrapDiagnostic<D extends { line: number; column: number; message: string }>(
  diagnostic: D,
  wrapped: Pick<WrappedEntry, 'serverLine' | 'lineCount'>,
): D
