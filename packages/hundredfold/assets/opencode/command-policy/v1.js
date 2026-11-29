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
 * LOADER CONSTRAINT: opencode 1.x calls every export of a plugin module as a
 * plugin, so this file exports exactly one thing.
 */
export const HundredfoldCommandPolicy = async () => {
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
  return {
    "tool.execute.before": async (input, output) => {
      if (input.tool !== "bash") return;
      if (unavailable) throw new Error(unavailable);
      const command = output.args && typeof output.args === "object" ? output.args.command : undefined;
      if (typeof command !== "string") return;
      const decision = evaluateCommandPolicy(command);
      if (decision.action === "block") throw new Error(decision.reason || "Command blocked by Hundredfold security policy");
    },
  };
};
