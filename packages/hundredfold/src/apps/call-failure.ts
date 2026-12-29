import type { CallErrorCode } from "./protocol.js";

/** Why a call of a server function has no result. The message goes to the caller; the stack stays in the gateway log. */
export class AppCallFailure extends Error {
  constructor(
    readonly code: CallErrorCode,
    message: string,
    readonly trace?: string,
  ) {
    super(message);
    this.name = "AppCallFailure";
  }
}
