/**
 * Why an app cannot load, for the person fixing it: one line naming the file and position when there is one. Thrown by
 * every step of the build and caught once, in `buildApp`, so a broken app is an outcome the inventory shows and never an
 * exception that reaches a request.
 */
export class AppLoadError extends Error {
  readonly file: string | null;
  readonly line: number | null;
  readonly column: number | null;
  readonly reason: string;

  constructor(reason: string, where: { file?: string; line?: number; column?: number } = {}) {
    const position = where.line === undefined ? "" : `:${where.line}${where.column === undefined ? "" : `:${where.column}`}`;
    super(where.file ? `${where.file}${position}: ${reason}` : reason);
    this.name = "AppLoadError";
    this.reason = reason;
    this.file = where.file ?? null;
    this.line = where.line ?? null;
    this.column = where.column ?? null;
  }
}
