import { afterEach, describe, expect, it } from "vitest";
import { parseClaudeCliModels } from "../claude-models.js";
import { sessionFallbackChain } from "../fallback-chain.js";
import { employeeSubject, engineSubject } from "../fallback-chain-subjects.js";
import { employeeUnservedProblems, unservedLinkProblems, warnUnservedLinks } from "../fallback-chain-served.js";
import type { FallbackChainEntry } from "../fallback-chain-wire.js";
import { setDiscoveredClaudeModelsForTest } from "../models.js";
import type { Employee, HundredfoldConfig, ModelRegistry } from "../types.js";
import { makeSession } from "../../sessions/__tests__/helpers/session-fixture.js";

/** A fallback link naming a Claude family alias is served wherever the family is, and one naming a model its engine does not serve is reported. */

const CATALOGUE = parseClaudeCliModels({
  models: [
    { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", supportsEffort: true },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", supportsEffort: true },
  ],
});

function claudeEntry(models: { id: string }[]): ModelRegistry[string] {
  return { name: "claude", available: true, defaultModel: "opus", effortMechanism: "none" as const, models: models.map(({ id }) => ({ id, label: id, supportsEffort: false, effortLevels: [] })) };
}
const registry = (models = CATALOGUE.models): ModelRegistry => ({
  claude: claudeEntry(models),
  opencode: { name: "opencode", available: true, defaultModel: "", effortMechanism: "none" as const, models: [] },
} as unknown as ModelRegistry);

const config = { engines: { default: "claude", claude: { bin: "claude", model: "opus" }, opencode: { bin: "opencode", model: "opencode/big-pickle" } } } as unknown as HundredfoldConfig;

function employee(overrides: Partial<Employee> = {}): Employee {
  return { name: "dev", displayName: "Dev", department: "eng", rank: "senior", engine: "opencode", model: "opencode/big-pickle", persona: "p", ...overrides };
}

const skipsOf = (fallback: FallbackChainEntry[], models?: { id: string }[]) =>
  sessionFallbackChain({
    config, employee: employee({ fallback: fallback as Employee["fallback"] }), registry: registry(models as typeof CATALOGUE.models),
    session: makeSession({ engine: "opencode", model: "opencode/big-pickle" }), health: {},
  }).links.slice(1).map((link) => link.skip);

afterEach(() => setDiscoveredClaudeModelsForTest(null));

describe("a haiku link", () => {
  it("is served by the alias, as the sonnet and opus links are", () => {
    expect(skipsOf([{ engine: "claude", model: "haiku" }, { engine: "claude", model: "opus" }])).toEqual([undefined, undefined]);
  });

  it("is still skipped where no Haiku is served", () => {
    expect(skipsOf([{ engine: "claude", model: "haiku" }], CATALOGUE.models.filter((m) => !/haiku/.test(m.id)))).toEqual(["model-not-served"]);
  });
});

describe("a Claude link naming a model the CLI does not offer but the gateway knows", () => {
  it("is served: the CLI's picker list is not every id it accepts", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    // claude-sonnet-4-5 and claude-opus-4-5 are priced, so known to be real; an unknown id still is not served.
    const chain: FallbackChainEntry[] = [{ engine: "claude", model: "claude-sonnet-4-5" }, { engine: "claude", model: "claude-opus-4-5" }, { engine: "claude", model: "claude-opus-9" }];
    expect(unservedLinkProblems("fallback", chain, registry())).toEqual([
      'fallback[2]: model "claude-opus-9" is not served by claude, so this link is always skipped (model-not-served)',
    ]);
    expect(skipsOf([{ engine: "claude", model: "claude-sonnet-4-5" }, { engine: "claude", model: "claude-opus-9" }])).toEqual([undefined, "model-not-served"]);
  });
});

describe("a link naming a model its engine does not serve", () => {
  const chain: FallbackChainEntry[] = [{ engine: "claude", model: "haiku" }, { engine: "claude", model: "claude-haiku-9" }, { engine: "opencode", model: "any/thing" }];

  it("is reported once the catalog is discovered, and not before", () => {
    expect(unservedLinkProblems("fallback", chain, registry())).toEqual([]);
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    expect(unservedLinkProblems("fallback", chain, registry())).toEqual([
      'fallback[1]: model "claude-haiku-9" is not served by claude, so this link is always skipped (model-not-served)',
    ]);
  });

  it("names a member of a balanced group by its place in the chain", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    expect(unservedLinkProblems("fallback", [{ group: [{ engine: "claude", model: "opus" }, { engine: "claude", model: "gone" }] } as unknown as FallbackChainEntry], registry()))
      .toEqual(['fallback[0].group[1]: model "gone" is not served by claude, so this link is always skipped (model-not-served)']);
  });

  it("is listed in the problems of an employee's chain and of an engine's", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    const env = { config: { engines: { ...config.engines, opencode: { ...(config.engines as { opencode: object }).opencode, fallback: chain } } } as unknown as HundredfoldConfig, registry: registry(), health: {}, limits: undefined } as never;
    const fromEmployee = employeeSubject(env, employee({ fallback: chain as Employee["fallback"] }), { scoped: false, remote: false });
    expect(fromEmployee.problems).toEqual([expect.stringContaining('"claude-haiku-9" is not served by claude')]);
    expect(engineSubject(env, "opencode").problems).toEqual([expect.stringContaining('fallback[1]: model "claude-haiku-9"')]);
    expect(employeeSubject(env, employee({ fallback: [{ engine: "claude", model: "haiku" }] as Employee["fallback"] }), { scoped: false, remote: false }).problems).toBeUndefined();
  });

  it("is left to the remote host's own catalog for a remote employee, in the chains view too", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    const env = { config, registry: registry(), health: {}, limits: undefined } as never;
    const remote = employee({ remoteHost: "build.example", fallback: chain as Employee["fallback"] });
    expect(employeeSubject(env, remote, { scoped: false, remote: true }).problems).toBeUndefined();
    expect(employeeUnservedProblems(employee({ remoteHost: "build.example", fallback: chain as Employee["fallback"] }), registry())).toEqual([]);
    expect(employeeUnservedProblems(employee({ fallback: chain as Employee["fallback"] }), registry())).toHaveLength(1);
  });

  it("is warned about once per message, naming the chain's owner", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    const warnings: string[] = [];
    const withEngineChain = { engines: { ...config.engines, claude: { bin: "claude", model: "opus", fallback: [{ engine: "claude", model: "ghost-model" }] } } } as unknown as HundredfoldConfig;
    const roster = [employee({ name: "writer", fallback: chain as Employee["fallback"] })];
    warnUnservedLinks(withEngineChain, registry(), roster, (message) => warnings.push(message));
    warnUnservedLinks(withEngineChain, registry(), roster, (message) => warnings.push(message));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("engines.claude");
    expect(warnings[0]).toContain('"ghost-model"');
    expect(warnings[1]).toContain("employee writer");
    expect(warnings[1]).toContain('"claude-haiku-9"');
  });

  it("warns again about a link that was fixed and later comes back", () => {
    setDiscoveredClaudeModelsForTest(CATALOGUE);
    const warnings: string[] = [];
    const bad = [employee({ name: "flip", fallback: [{ engine: "claude", model: "ghost" }] as Employee["fallback"] })];
    const fixed = [employee({ name: "flip", fallback: [{ engine: "claude", model: "opus" }] as Employee["fallback"] })];
    for (const roster of [bad, bad, fixed, bad]) warnUnservedLinks(config, registry(), roster, (message) => warnings.push(message));
    expect(warnings).toHaveLength(2);
  });
});
