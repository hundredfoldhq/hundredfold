import { describe, expect, it } from "vitest";
import { workGrantsConfigProblems, workGrantsConfigWarnings, type WorkGrantsConfig } from "../config.js";
import { combineHeavy } from "../heavy.js";
import { hostPolicy } from "../host-policy.js";
import { parsePolicy } from "../policy.js";
import type { HeavyRule } from "../types.js";

/** A test list in the shape `heavy-defaults.ts` will export. */
const DEFAULTS: readonly HeavyRule[] = [
  { match: "pnpm test", cpus: null, runMinutes: null },
  { match: "pnpm build", cpus: null, runMinutes: null },
  { match: "docker build", cpus: 4, runMinutes: 90 },
];

const config = (workGrants: WorkGrantsConfig) => ({ workGrants });

describe("the heavy commands a host is told", () => {
  it("are the defaults less those removed, plus those added, an added one replacing a default", () => {
    const rules = combineHeavy(DEFAULTS, { add: [{ match: "make release", cpus: 16 }, { match: "docker build" }], remove: ["pnpm build"] });
    expect(rules).toEqual([
      { match: "pnpm test", cpus: null, runMinutes: null },
      { match: "make release", cpus: 16, runMinutes: null },
      { match: "docker build", cpus: null, runMinutes: null },
    ]);
    expect(combineHeavy(DEFAULTS, undefined)).toEqual(DEFAULTS);
  });

  it("takes a removal that is no default, warns of it by its path, and holds the rest of the list", () => {
    const workGrants = { heavy: { remove: ["pnpm biuld", "pnpm build"] } };
    expect(workGrantsConfigProblems(workGrants)).toEqual([]);
    expect(workGrantsConfigWarnings(workGrants, DEFAULTS)).toEqual([
      'workGrants.heavy.remove[0]: is no default command, so it removes nothing (got "pnpm biuld")',
    ]);
    expect(combineHeavy(DEFAULTS, workGrants.heavy).map((rule) => rule.match))
      .toEqual(DEFAULTS.map((rule) => rule.match).filter((match) => match !== "pnpm build"));
  });
});

describe("the policy sent to a host", () => {
  const settings: WorkGrantsConfig = {
    enabled: true, wrap: false, heavy: { remove: ["pnpm build"] },
    hosts: { local: { backend: "enforced", grantCpus: 8, sessionCpus: 0 }, box: { backend: "command", command: ["run", "--"], atOnce: 2 }, spare: { backend: "off" } },
  };

  it("carries the settings, unset as null, in the shape the host reads", () => {
    const policy = hostPolicy(config(settings), "local", DEFAULTS)!;
    expect(policy).toEqual({
      version: 1, backend: "enforced", grantCpus: 8, grantSize: null, sessionCpus: 0, sessionsCpus: null, containerCpus: null, atOnce: null,
      waitMinutes: null, runMinutes: null, command: null, wrap: false, heavy: [DEFAULTS[0], DEFAULTS[2]],
    });
    expect(parsePolicy(policy)).toEqual(policy);
    expect(parsePolicy(hostPolicy(config(settings), "box", DEFAULTS))).toMatchObject({ backend: "command", command: ["run", "--"], atOnce: 2 });
  });

  it("is null where this gateway is off", () => {
    expect(hostPolicy(config(settings), "spare")).toBeNull();
    expect(hostPolicy(config(settings), "other")).toBeNull();
    expect(hostPolicy(config({ ...settings, enabled: false }), "local")).toBeNull();
  });
});
