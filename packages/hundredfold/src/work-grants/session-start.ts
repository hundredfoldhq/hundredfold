/** Where a turn says an engine is starting on a host, so the loop can give that host its policy in the background. */
import type { RemoteTarget } from "../shared/types.js";
import { workGrantsHostKey } from "./config.js";

let listener = (_host: string): void => {};

export function onWorkGrantsSessionStart(listen: (host: string) => void): void {
  listener = listen;
}

/** The engine a turn is about to run, having said which host it runs on. It never waits: the listener only starts a call. */
export function announcingStart<T>(engine: T, target: RemoteTarget | undefined): T {
  listener(workGrantsHostKey(target));
  return engine;
}
