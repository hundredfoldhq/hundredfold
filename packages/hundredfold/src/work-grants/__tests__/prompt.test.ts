import { describe, expect, it } from "vitest";
import { buildPlatformContextRefresh, fingerprintPlatformContext } from "../../engines/platform-context.js";
import { buildContext, buildPlatformContextSnapshot, type BuildContextOptions } from "../../sessions/context.js";
import { withoutPlatformContextRefresh } from "../../shared/platform-context-refresh.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import type { WorkGrantsConfig } from "../config.js";
import { HEAVY_WORK_LINE } from "../skill.js";

const HOSTS: WorkGrantsConfig["hosts"] = { local: { backend: "enforced" }, "agent@box": { backend: "command", command: ["run"] } };

function options(workGrants: WorkGrantsConfig | undefined, employee?: Partial<Employee>): BuildContextOptions {
  return {
    source: "web", channel: "web", user: "operator", sessionId: "s-1",
    ...(employee ? { employee: { name: "dev", displayName: "Dev", department: "ops", rank: "employee", engine: "claude", model: "opus", persona: "p", ...employee } as Employee } : {}),
    config: { gateway: { port: 8123 }, engines: { default: "claude", claude: { model: "opus" } }, ...(workGrants ? { workGrants } : {}) } as unknown as HundredfoldConfig,
  };
}

const asked = (workGrants: WorkGrantsConfig | undefined, employee?: Partial<Employee>) =>
  buildContext(options(workGrants, employee)).includes(HEAVY_WORK_LINE);

describe("the heavy work line", () => {
  it("is in the prompt of a session whose host has a backend", () => {
    const on = { enabled: true, hosts: HOSTS };
    expect(asked(on)).toBe(true);
    expect(asked(on, {})).toBe(true);
    expect(asked(on, { remoteHost: "box", remoteUser: "agent", remoteCwd: "/srv/work" })).toBe(true);
    expect(asked(on, { remoteHost: "other", remoteCwd: "/srv/work" })).toBe(false);
    expect(asked({ enabled: true, hosts: { local: { backend: "off" } } })).toBe(false);
  });

  it("leaves the prompt and its fingerprint as they were while the feature is off", () => {
    const off = options({ enabled: false, hosts: HOSTS });
    const absent = options(undefined);
    expect(buildContext(off)).toBe(buildContext(absent));
    expect(fingerprintPlatformContext(buildPlatformContextSnapshot(off))).toBe(fingerprintPlatformContext(buildPlatformContextSnapshot(absent)));
  });

  it("reaches a resumed session after the switch, in a block that still comes off the stored message", () => {
    const before = buildPlatformContextSnapshot(options(undefined));
    const after = buildPlatformContextSnapshot(options({ enabled: true, hosts: HOSTS }));
    expect(fingerprintPlatformContext(after)).not.toBe(fingerprintPlatformContext(before));
    const refresh = buildPlatformContextRefresh(after);
    expect(refresh).toContain(`- ${HEAVY_WORK_LINE}`);
    expect(withoutPlatformContextRefresh(`${refresh}\n\nrun the tests`)).toBe("run the tests");
  });
});
