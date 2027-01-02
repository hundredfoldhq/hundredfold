import type { ResolvedFallbackLink } from "../shared/fallback-chain-wire.js";
import { isCompactCommand, isRawEngineCommand } from "../shared/skill-commands.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import { claudeLinkRefusal } from "./fallback-link-run.js";
import { metaOf, readFallbackRun } from "./fallback-run.js";
import type { RateLimitHandlerOpts } from "./rate-limit-contract.js";
import { rateLimitAccount } from "./rate-limit-account.js";
import { rateLimitRemoteTarget } from "./rate-limit-remote-target.js";
import { chooseSubstituteOrReason, type ChooseSubstituteInput, type SubstituteChoice } from "./rate-limit-substitute.js";
import { remoteScopeFor } from "./session-cwd.js";
import { sessionRemoteTarget } from "./session-account.js";
import type { TurnInput } from "./turn/types.js";

/**
 * A Claude turn whose own login is refused (signed out, or `authentication_failed`) moves along its
 * chain as a limited one does. It differs in what follows: no limit is recorded, and with nothing to
 * take it the turn fails at once, since no clock signs a login in again.
 */

/** Whether some link of the session's chain could take a turn its Claude login refused. */
export function signedOutTurnCanMove(turn: TurnInput): boolean {
  const { session, employee, config, prompt } = turn;
  // An engine command means nothing in another conversation.
  if (session.engine !== "claude" || isCompactCommand(prompt) || isRawEngineCommand("claude", prompt)) return false;
  const remoteTarget = rateLimitRemoteTarget({
    ...sessionRemoteTarget(employee, remoteScopeFor(config.remote, session), session), session, employee, config,
  });
  const { account } = rateLimitAccount("claude", employee, session);
  return hasUsableLink({
    config, engines: turn.engines, session, employee, account, signedOutAccount: account, remoteTarget,
    remote: isRemoteTarget(remoteTarget) ? remoteTarget : undefined,
  });
}

/** Look along the chain, without moving the session, for a link that would be launched. */
function hasUsableLink(input: ChooseSubstituteInput): boolean {
  const tried = [...(readFallbackRun(metaOf(input.session))?.tried ?? [])];
  let run: ChooseSubstituteInput["run"];
  for (;;) {
    const { choice, next } = chooseSubstituteOrReason({ ...input, ...(run ? { run } : {}) });
    if (!choice || !next || tried.includes(next.link.key)) return false;
    if (wouldLaunch(input, choice, next.link)) return true;
    tried.push(next.link.key);
    run = { position: next.index, at: next.link.key, tried };
  }
}

/** Not the refused login under another model, and not a Claude account the launch gate turns away. */
function wouldLaunch(input: ChooseSubstituteInput, choice: SubstituteChoice, link: ResolvedFallbackLink): boolean {
  if (choice.engine === "claude" && link.account === input.signedOutAccount) return false;
  return !claudeLinkRefusal({ employee: input.employee } as RateLimitHandlerOpts, choice);
}
