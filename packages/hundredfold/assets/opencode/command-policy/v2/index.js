/**
 * Hundredfold's command policy for OpenCode 2 (staged by Hundredfold in every session's
 * config; see docs/engines-opencode.md, "Command policy").
 *
 * Claude sessions have every shell command judged by the gateway's command
 * policy before it runs (a PreToolUse hook). OpenCode has no such hook, so this
 * plugin asks the same function, from the install this package ships in, about
 * each `shell` call, and stops a call it refuses with the policy's reason: the
 * model is told, and the turn carries on. One policy, so the same command gets
 * the same answer on either engine.
 *
 * The policy module is found next to this package's install (`dist/`), or at
 * HUNDREDFOLD_COMMAND_POLICY_MODULE (a file URL; set by the tests). If it
 * cannot be loaded, every shell call is refused with that reason (fail closed).
 *
 * On a host with work grants it also runs a heavy command through a grant, once
 * the policy has allowed it (`work-grants/opencode-grant.ts`). That module is
 * loaded only there (or from HUNDREDFOLD_OPENCODE_GRANT_MODULE, set by the
 * tests); a command it cannot handle runs as asked.
 */
export default {
  id: "hundredfold-command-policy",
  setup: async (ctx) => {
    const url = process.env.HUNDREDFOLD_COMMAND_POLICY_MODULE || new URL("../../../../dist/src/shared/command-policy.js", import.meta.url).href;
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
        const grants = process.env.HUNDREDFOLD_OPENCODE_GRANT_MODULE || new URL("../../../../dist/src/work-grants/opencode-grant.js", import.meta.url).href;
        ({ applyGrant } = await import(grants));
      } catch (error) {
        console.error(`hundredfold: work grants unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // The rules of the agent that made the call, which OpenCode gives merged with the configuration's own.
    const rulesFor = async (agentID, sessionID) => {
      const agent = (await ctx.agent.list()).data.find((one) => one.id === agentID);
      const session = await ctx.session.get({ sessionID });
      return agent && [...agent.permissions, ...((session.data ?? session).permissions ?? [])];
    };
    await ctx.tool.hook("execute.before", async (event) => {
      const input = event.input;
      if (event.tool !== "shell" || !input || typeof input !== "object") return;
      if (unavailable) throw new Error(unavailable);
      if (typeof input.command !== "string") return;
      const decision = evaluateCommandPolicy(input.command);
      if (decision.action === "block") throw new Error(decision.reason || "Command blocked by Hundredfold security policy");
      try {
        await applyGrant?.(input, () => rulesFor(event.agent, event.sessionID));
      } catch (error) {
        console.error(`hundredfold: command left as asked: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  },
};
