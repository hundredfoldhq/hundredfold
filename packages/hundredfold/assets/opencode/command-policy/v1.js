/**
 * Hundredfold's command policy for opencode 1.x (staged by Hundredfold in every session's
 * config; see docs/engines-opencode.md, "Command policy").
 *
 * Claude sessions have every shell command judged by the gateway's command
 * policy before it runs (a PreToolUse hook). opencode has no such hook, so this
 * plugin asks the same function, from the install this file ships in, about
 * each `bash` call, and stops a call it refuses with the policy's reason: the
 * model is told, and the turn carries on. One policy, so the same command gets
 * the same answer on either engine.
 *
 * The policy module is found next to this file's package (`dist/`), or at
 * HUNDREDFOLD_COMMAND_POLICY_MODULE (a file URL; set by the tests). If it
 * cannot be loaded, every shell call is refused with that reason (fail closed).
 *
 * On a host with work grants it also runs a heavy command through a grant, once
 * the policy has allowed it (`work-grants/opencode-grant.ts`). That module is
 * loaded only there (or from HUNDREDFOLD_OPENCODE_GRANT_MODULE, set by the
 * tests); a command it cannot handle runs as asked.
 *
 * LOADER CONSTRAINT: opencode 1.x calls every export of a plugin module as a
 * plugin, so this file exports exactly one thing.
 */
export const HundredfoldCommandPolicy = async (plugin) => {
  const url = process.env.HUNDREDFOLD_COMMAND_POLICY_MODULE || new URL("../../../dist/src/shared/command-policy.js", import.meta.url).href;
  let evaluateCommandPolicy;
  let unavailable;
  try {
    ({ evaluateCommandPolicy } = await import(url));
  } catch (error) {
    // Fail closed: a policy that cannot load must not be a policy that allows everything.
    unavailable = `command policy unavailable: ${error instanceof Error ? error.message : String(error)}`;
    console.error(`hundredfold: ${unavailable}`);
  }
  let applyGrant;
  if (process.env.HUNDREDFOLD_GRANTS_GATEWAY) {
    try {
      const grants = process.env.HUNDREDFOLD_OPENCODE_GRANT_MODULE || new URL("../../../dist/src/work-grants/opencode-grant.js", import.meta.url).href;
      ({ applyGrant } = await import(grants));
    } catch (error) {
      console.error(`hundredfold: work grants unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // The rules in force for the session's agent, which OpenCode gives merged with the configuration's own.
  const rulesFor = async (sessionID) => {
    const session = (await plugin.client.session.get({ path: { id: sessionID } })).data;
    const agents = (await plugin.client.app.agents()).data;
    const agent = agents.find((one) => one.name === session.agent);
    return agent && [...agent.permission, ...(session.permission ?? [])];
  };
  return {
    "tool.execute.before": async (input, output) => {
      if (input.tool !== "bash") return;
      if (unavailable) throw new Error(unavailable);
      const command = output.args && typeof output.args === "object" ? output.args.command : undefined;
      if (typeof command !== "string") return;
      const decision = evaluateCommandPolicy(command);
      if (decision.action === "block") throw new Error(decision.reason || "Command blocked by Hundredfold security policy");
      try {
        await applyGrant?.(output.args, () => rulesFor(input.sessionID));
      } catch (error) {
        console.error(`hundredfold: command left as asked: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
};
