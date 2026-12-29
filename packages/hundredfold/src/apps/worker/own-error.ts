import type { CallErrorCode } from "../protocol.js";

/** The errors the worker itself raises with a code of its own. An app's error carrying the same code is only a failure. */
const codes = new WeakMap<object, CallErrorCode>();

export function ownError(code: CallErrorCode, message: string): Error {
  const error = Object.assign(new Error(message), { code });
  codes.set(error, code);
  return error;
}

export function codeOf(thrown: unknown): CallErrorCode {
  return (typeof thrown === "object" && thrown !== null && codes.get(thrown)) || "failed";
}
