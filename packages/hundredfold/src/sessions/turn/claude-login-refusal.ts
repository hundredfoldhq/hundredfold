import { refuseClaudeLaunch } from "../claude-auth-watch.js";
import { sessionClaudeProfile } from "../session-account.js";
import { verifyLocalClaudeProfile } from "../../shared/claude-profile-signin.js";
import type { TurnInput } from "./types.js";

/**
 * The Claude login gates, last among a turn's refusals because they read the
 * disk or the Keychain. Undefined when the turn may run.
 */
export function refuseClaudeLogin(input: TurnInput): string | undefined {
  if (input.session.engine !== "claude") return undefined;
  return refuseUnsignedClaudeProfile(input) ?? refuseDeadClaudeLogin(input);
}

/**
 * A named profile must exist and be signed in (FR-054). Unlike the default
 * login's check below, a terminal-view turn is not exempt: a signed-out profile
 * puts Claude Code's login screen in front of the turn.
 */
function refuseUnsignedClaudeProfile(input: TurnInput): string | undefined {
  return verifyLocalClaudeProfile(sessionClaudeProfile(input.session, input.employee));
}

/**
 * A Claude launch on credentials a launch has already proved dead (or that the
 * disk says cannot work) costs a spawn and a guaranteed `authentication_failed`,
 * and says nothing new. The terminal view's own engine is exempt: that is a human
 * at a terminal who can read the error themselves. Every dashboard turn names its
 * engine, so naming the registered one is not that.
 */
function refuseDeadClaudeLogin(input: TurnInput): string | undefined {
  if (input.engineOverride && input.engineOverride !== input.engines.get(input.session.engine)) return undefined;
  return refuseClaudeLaunch(input.employee, new Date(), input.session);
}
