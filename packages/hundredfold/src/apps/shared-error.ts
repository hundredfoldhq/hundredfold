export type SharedErrorCode = "not-declared" | "kind" | "too-large" | "invalid" | "no-item";

/** A write the store refuses. The message is for the app's author, whoever made the write. */
export class SharedError extends Error {
  constructor(
    readonly code: SharedErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SharedError";
  }
}
