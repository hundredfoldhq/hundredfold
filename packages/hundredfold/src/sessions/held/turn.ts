import type { HeldEngine } from "./flags.js";
import type { HeldToolset } from "./held-sessions.js";

/** What an engine is told about a held turn, in `EngineRunOpts.held`. */
export interface HeldTurn {
  sessionId: string;
  engine: HeldEngine;
  toolset: HeldToolset;
  /** The gateway's own tool names the session is held to, as its server serves them. */
  tools: string[];
  /** The name the gateway's server is registered under. */
  serverName: string;
  /** The version of the engine this turn's process was found to be, which passed the check. */
  version: string;
}
