import type { HostVerb } from "./permissions.js";

/**
 * What a backend verb throws when it could not do the thing.
 *
 * The in-process functions behind the door answer in their own vocabularies: the
 * notes store returns a `NoteStoreResult` discriminated union, the gateway link
 * has no gateway to call. Handing either of those to an app as a *successful*
 * return would make the caller parse an internal shape this contract never
 * described — and the `{ ok: false }` case is the one an app is most likely to
 * skip. So every one of them becomes this: a rejection, naming the verb.
 *
 * `HostDeniedError` is the sibling case, thrown by the permission gate and
 * carrying the same `verb`, so one catch can read both.
 */
export class HostVerbError extends Error {
  readonly verb: HostVerb;
  /** The failing function's own reason code, passed through rather than
   *  flattened, so an app can branch on "not-found" without reading prose. */
  readonly reason: string;

  constructor(verb: HostVerb, reason: string, message: string) {
    super(message);
    this.name = "AppHostError";
    this.verb = verb;
    this.reason = reason;
  }
}
