import { describe, expect, it } from "vitest";
import { validateConfigShape } from "../../shared/config.js";
import { parseConfigYaml } from "../../shared/config-yaml.js";
import { mergeConfigUpdate } from "../../gateway/config-payload.js";
import { workGrantsBackend, workGrantsConfigProblems, workGrantsHostKey, workGrantsOn, workGrantsWrapOn, type WorkGrantsConfig } from "../config.js";

const EXAMPLE = `
workGrants:
  enabled: true
  hosts:
    local:
      backend: enforced
      grantCpus: 32
      grantSize: 8
      sessionCpus: 4
      sessionsCpus: 12
      containerCpus: 12
      waitMinutes: 25
      runMinutes: 60
    build-box:
      backend: command
      command: ["my-grant", "run", "--"]
      atOnce: 4
    agent@192.0.2.7:
      backend: off
  wrap: true
  heavy:
    add: [{ match: "make release", cpus: 16, runMinutes: 90 }]
    remove: ["pnpm build"]
`;

const problemsOf = (workGrants: unknown) => workGrantsConfigProblems(workGrants);

describe("workGrants config", () => {
  it("accepts the contract's example, reading `off` as a word", () => {
    const parsed = parseConfigYaml(EXAMPLE) as { workGrants: WorkGrantsConfig };
    expect(problemsOf(parsed.workGrants)).toEqual([]);
    expect(parsed.workGrants.hosts?.["agent@192.0.2.7"]?.backend).toBe("off");
  });

  it("accepts no block, an empty block and unset numbers", () => {
    expect(problemsOf(undefined)).toEqual([]);
    expect(problemsOf(null)).toEqual([]);
    expect(problemsOf({ hosts: null, heavy: null })).toEqual([]);
    expect(problemsOf({ hosts: { local: { backend: "enforced", grantCpus: null, command: null } } })).toEqual([]);
  });

  it("takes 0 as no limit only where the host contract does", () => {
    expect(problemsOf({ hosts: { local: { sessionCpus: 0, sessionsCpus: 0, containerCpus: 0, atOnce: 0 } } })).toEqual([]);
    expect(problemsOf({ hosts: { local: { grantCpus: 0, grantSize: 0, waitMinutes: 0, runMinutes: 0 } } }).map((line) => line.split(":")[0])).toEqual([
      "workGrants.hosts.local.grantCpus", "workGrants.hosts.local.grantSize", "workGrants.hosts.local.waitMinutes", "workGrants.hosts.local.runMinutes",
    ]);
  });

  it("does not refuse numbers that add up to more than any host has", () => {
    expect(problemsOf({ hosts: { local: { backend: "enforced", grantCpus: 4096, sessionsCpus: 4096, containerCpus: 4096 } } })).toEqual([]);
  });

  it.each([
    [[], "workGrants: must be a mapping"],
    [{ enabled: "yes" }, 'workGrants.enabled: must be true or false (got "yes")'],
    [{ enable: true }, "workGrants.enable: is not a setting"],
    [{ wrap: 1 }, "workGrants.wrap: must be true or false (got 1)"],
    [{ hosts: [] }, "workGrants.hosts: must be a mapping"],
    [{ hosts: { local: true } }, "workGrants.hosts.local: must be a mapping"],
    [{ hosts: { "-oProxyCommand=x": {} } }, 'workGrants.hosts.-oProxyCommand=x: must be "local" or a remote destination (host or user@host)'],
    [{ hosts: { "@box": {} } }, 'workGrants.hosts.@box: must be "local" or a remote destination (host or user@host)'],
    [{ hosts: { "build-box": { grantCPUs: 4 } } }, "workGrants.hosts.build-box.grantCPUs: is not a setting"],
    [{ hosts: { "build-box": { grantCpus: "4" } } }, 'workGrants.hosts.build-box.grantCpus: must be a whole number of at least 1 (got "4")'],
    [{ hosts: { local: { backend: "systemd" } } }, 'workGrants.hosts.local.backend: must be off, enforced or command (got "systemd")'],
    [{ hosts: { local: { backend: "command" } } }, "workGrants.hosts.local.command: is needed when backend is command"],
    [{ hosts: { local: { command: [] } } }, "workGrants.hosts.local.command: must name a program"],
    [{ hosts: { local: { command: "run it" } } }, "workGrants.hosts.local.command: must be a list"],
    [{ hosts: { local: { command: ["a", 2] } } }, "workGrants.hosts.local.command[1]: must be a non-empty string"],
    [{ heavy: { add: ["make"] } }, "workGrants.heavy.add[0]: must be a mapping"],
    [{ heavy: { add: [{ cpus: 2 }] } }, "workGrants.heavy.add[0].match: must be the words a command starts with"],
    [{ heavy: { add: [{ match: "make", cpus: 0 }] } }, "workGrants.heavy.add[0].cpus: must be a whole number of at least 1 (got 0)"],
    [{ heavy: { remove: [""] } }, "workGrants.heavy.remove[0]: must be a non-empty string"],
    [{ heavy: { removed: [] } }, "workGrants.heavy.removed: is not a setting"],
  ])("names the mistake in %j by its path", (workGrants, problem) => {
    expect(problemsOf(workGrants)).toContain(problem);
  });

  it("is checked by the shape validator the file and Settings both go through", () => {
    expect(validateConfigShape({ workGrants: { hosts: { local: { backend: "on" } } } })).toContain(
      'workGrants.hosts.local.backend: must be off, enforced or command (got "on")',
    );
  });

  it("lets a Settings save clear a number, a host and a list", () => {
    const merged = mergeConfigUpdate(
      { workGrants: { enabled: true, hosts: { local: { backend: "enforced", grantCpus: 8 }, box: { backend: "off" } }, heavy: { add: [{ match: "a" }, { match: "b" }] } } },
      { workGrants: { hosts: { local: { grantCpus: null }, box: null }, heavy: { add: [{ match: "b" }] } } },
    );
    expect(merged.workGrants).toEqual({ enabled: true, hosts: { local: { backend: "enforced" } }, heavy: { add: [{ match: "b" }] } });
  });

  it("never writes a null number a Settings save sends, in a host or in a rule", () => {
    const merged = mergeConfigUpdate({}, {
      workGrants: { hosts: { local: { backend: "enforced", grantCpus: null } }, heavy: { add: [{ match: "a", cpus: null, runMinutes: 9 }] } },
    });
    expect(merged.workGrants).toStrictEqual({ hosts: { local: { backend: "enforced" } }, heavy: { add: [{ match: "a", runMinutes: 9 }] } });
  });

  it("is off unless switched on, and wraps unless switched off", () => {
    expect(workGrantsOn({})).toBe(false);
    expect(workGrantsOn({ workGrants: {} })).toBe(false);
    expect(workGrantsOn({ workGrants: { enabled: true } })).toBe(true);
    expect(workGrantsWrapOn({ workGrants: {} })).toBe(true);
    expect(workGrantsWrapOn({ workGrants: { wrap: false } })).toBe(false);
  });

  it("gives a host a backend only while the feature is on and the config names it", () => {
    const hosts = { local: { backend: "enforced" as const }, "agent@box": { backend: "command" as const } };
    expect(workGrantsBackend({ workGrants: { enabled: false, hosts } }, "local")).toBe("off");
    expect(workGrantsBackend({ workGrants: { enabled: true, hosts } }, "local")).toBe("enforced");
    expect(workGrantsBackend({ workGrants: { enabled: true, hosts } }, "agent@box")).toBe("command");
    expect(workGrantsBackend({ workGrants: { enabled: true, hosts } }, "other")).toBe("off");
    expect(workGrantsBackend({ workGrants: { enabled: true, hosts } }, "toString")).toBe("off");
    expect(workGrantsBackend({ workGrants: { enabled: true } }, "local")).toBe("off");
  });

  it("keys a remote agent's host by its ssh destination", () => {
    expect(workGrantsHostKey(undefined)).toBe("local");
    expect(workGrantsHostKey({})).toBe("local");
    expect(workGrantsHostKey({ remoteHost: "box" })).toBe("box");
    expect(workGrantsHostKey({ remoteHost: "box", remoteUser: "agent" })).toBe("agent@box");
  });
});
