/**
 * The check of a held opencode session, made before each message is posted: the agent's permissions and then the
 * session's own, read back as one list, because the engine joins them in that order and the last match wins.
 *
 * After the last rule that denies every action on everything, each rule is a deny, or an allow for one tool on the
 * session's list by its exact name. "Ask" counts as an allow, since the engine looks for an answer saved earlier.
 * With no such rule the list is loose, and so is an answer that is not a list of rules, or a session's without its
 * rules. With no agent, or an agent with nothing in it, the engine has not loaded the folder yet: that is a slow
 * engine, not a loose one.
 */

export interface OpencodeRule {
  action?: unknown;
  resource?: unknown;
  effect?: unknown;
}

export type HeldPermissionVerdict =
  | { ok: true }
  | { ok: false; kind: "slow" | "loose"; reason: string };

/** The rules of an answer, or undefined when it is not a list of rules: a list with anything in it that is not a rule is not read. */
function rulesOf(value: unknown): OpencodeRule[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const isRule = (rule: unknown): rule is OpencodeRule => typeof rule === "object" && rule !== null && !Array.isArray(rule);
  return value.every(isRule) ? value : undefined;
}

const isDenyAll = (rule: OpencodeRule): boolean => rule.action === "*" && rule.resource === "*" && rule.effect === "deny";

/** The first rule after the last deny of everything that allows more than the list, or undefined when none does. */
function looseRuleAfterLastDeny(joined: readonly OpencodeRule[], expected: readonly string[]): OpencodeRule | undefined {
  const last = joined.reduce((at, rule, index) => (isDenyAll(rule) ? index : at), -1);
  const allowed = new Set(expected);
  const permitted = (rule: OpencodeRule): boolean =>
    rule.effect === "deny" || ((rule.effect === "allow" || rule.effect === "ask") && typeof rule.action === "string" && allowed.has(rule.action));
  return joined.slice(last + 1).find((rule) => !permitted(rule));
}

export function checkHeldAgentPermissions(agentRules: unknown, sessionRules: unknown, expected: readonly string[]): HeldPermissionVerdict {
  if (agentRules === undefined || agentRules === null) return { ok: false, kind: "slow", reason: "the engine has no such agent yet" };
  const agent = rulesOf(agentRules);
  if (agent === undefined) return { ok: false, kind: "loose", reason: "the agent's permissions could not be read" };
  if (agent.length === 0) return { ok: false, kind: "slow", reason: "the engine has no such agent yet" };
  // The gateway always gives a session its rules, so an answer without them is not the session's.
  const session = rulesOf(sessionRules);
  if (session === undefined) return { ok: false, kind: "loose", reason: "the session's permissions could not be read" };
  const joined = [...agent, ...session];
  if (!joined.some(isDenyAll)) return { ok: false, kind: "loose", reason: "no rule denies every action" };
  if (looseRuleAfterLastDeny(joined, expected)) return { ok: false, kind: "loose", reason: "a rule after the last deny of everything allows more than the session's tools" };
  return { ok: true };
}
