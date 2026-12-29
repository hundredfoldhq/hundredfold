import { describe, expect, it } from "vitest";
import { effectivePolicy, parsePolicy, PolicyError } from "../policy.js";
import type { HostPolicy } from "../types.js";

const A = "aaaaaaaa";
const B = "bbbbbbbb";

function policy(changes: Partial<HostPolicy> = {}): HostPolicy {
  return {
    version: 1, backend: "enforced", grantCpus: null, grantSize: null, sessionCpus: null, sessionsCpus: null,
    containerCpus: null, atOnce: null, waitMinutes: null, runMinutes: null, command: null, wrap: true, heavy: [],
    ...changes,
  };
}

const inForce = (policies: [string, HostPolicy][], cpus = 64, gateway: string | null = A) =>
  effectivePolicy(new Map(policies), cpus, gateway);

describe("effectivePolicy", () => {
  it("fills unset numbers from the host's CPU count", () => {
    expect(inForce([[A, policy()]])).toMatchObject({
      grantCpus: 32, grantSize: 8, sessionCpus: 4, sessionsCpus: 12, containerCpus: 12,
      atOnce: null, waitMinutes: 25, runMinutes: 60,
    });
  });

  it("never turns a default into 'no limit' on a small host", () => {
    expect(inForce([[A, policy()]], 2)).toMatchObject({
      grantCpus: 1, grantSize: 2, sessionCpus: 1, sessionsCpus: 1, containerCpus: 1,
    });
  });

  it("takes the smallest of each number, after the defaults", () => {
    const found = inForce([
      [A, policy({ grantCpus: 48, grantSize: 4, sessionsCpus: 20, atOnce: 6 })],
      [B, policy({ grantSize: 16, containerCpus: 2, atOnce: 3 })],
    ]);
    expect(found).toMatchObject({ grantCpus: 32, grantSize: 4, sessionsCpus: 12, containerCpus: 2, atOnce: 3 });
  });

  it("does not let 0, no limit, remove another gateway's limit", () => {
    const found = inForce([
      [A, policy({ sessionCpus: 0, sessionsCpus: 0, containerCpus: 0, atOnce: 0 })],
      [B, policy({ sessionCpus: 6, atOnce: 2 })],
    ]);
    expect(found).toMatchObject({ sessionCpus: 6, sessionsCpus: 12, containerCpus: 12, atOnce: 2 });
    expect(inForce([[A, policy({ sessionCpus: 0 })]])?.sessionCpus).toBeNull();
  });

  it("holds grant numbers to at least 1", () => {
    expect(inForce([[A, policy({ grantCpus: 0, grantSize: 0 })]])).toMatchObject({ grantCpus: 1, grantSize: 1 });
  });

  it("keeps each gateway's own wait, run limit and command, and gives a person the smallest wait and run", () => {
    const policies: [string, HostPolicy][] = [
      [B, policy({ backend: "command", waitMinutes: 5, runMinutes: 90, command: ["second"] })],
      [A, policy({ backend: "command", waitMinutes: 40, runMinutes: 10, command: ["first"] })],
    ];
    expect(inForce(policies, 64, B)).toMatchObject({ waitMinutes: 5, runMinutes: 90, command: ["second"] });
    expect(inForce(policies, 64, A)).toMatchObject({ waitMinutes: 40, runMinutes: 10, command: ["first"] });
    expect(inForce(policies, 64, null)).toMatchObject({ waitMinutes: 5, runMinutes: 10, command: ["first"] });
  });

  it("is off for a gateway with no policy here, and for a person only when nobody has one", () => {
    expect(inForce([[B, policy()]], 64, A)).toBeNull();
    expect(inForce([[B, policy()]], 64, null)).not.toBeNull();
    expect(inForce([], 64, null)).toBeNull();
  });

  it("refuses two different backends, naming both gateways", () => {
    const mixed: [string, HostPolicy][] = [[A, policy()], [B, policy({ backend: "command" })]];
    expect(() => inForce(mixed)).toThrow(PolicyError);
    expect(() => inForce(mixed, 64, null)).toThrow(/aaaaaaaa is enforced, bbbbbbbb is command/);
  });
});

describe("parsePolicy", () => {
  it("reads a whole policy and drops keys it does not know", () => {
    const given = policy({ command: ["run-remote", "--"], heavy: [{ match: "make release", cpus: 16, runMinutes: null }] });
    expect(parsePolicy({ ...given, later: true })).toEqual(given);
  });

  it.each([
    [{ version: 2 }, "policy.version"],
    [{ backend: "off" }, "policy.backend"],
    [{ grantCpus: -1 }, "policy.grantCpus"],
    [{ grantSize: 1.5 }, "policy.grantSize"],
    [{ waitMinutes: "25" }, "policy.waitMinutes"],
    [{ wrap: "true" }, "policy.wrap"],
    [{ command: [] }, "policy.command"],
    [{ command: "make" }, "policy.command"],
    [{ heavy: [{ match: " " }] }, "policy.heavy[0].match"],
    [{ heavy: [{ match: "make", cpus: -2 }] }, "policy.heavy[0].cpus"],
  ])("names the field that is wrong: %o", (change, path) => {
    expect(() => parsePolicy({ ...policy(), ...change })).toThrow(path);
  });
});
