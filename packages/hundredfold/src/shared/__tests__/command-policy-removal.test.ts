import { describe, expect, it } from "vitest";
import { evaluateCommandPolicy } from "../command-policy.js";
import { ALLOWED_REMOVALS, REFUSED_DISK_COMMANDS, REFUSED_REMOVALS } from "./command-policy-removals.js";

const REMOTE = { remoteMountRoot: "/mnt/gateway-home", gatewayHome: "/srv/gateway/home" };

describe("destructive removal", () => {
  it.each(REFUSED_REMOVALS)("refuses %j", (command) => {
    expect(evaluateCommandPolicy(command), command).toEqual({ action: "block", reason: expect.stringMatching(/^Refusing /) });
  });

  it.each(ALLOWED_REMOVALS)("allows %j", (command) => {
    expect(evaluateCommandPolicy(command), command).toEqual({ action: "allow" });
  });

  it("names the sudo refusal as such, and any other as a home/root path", () => {
    expect(evaluateCommandPolicy("rm -rf /").reason).toBe("Refusing destructive recursive removal of a home/root path");
    expect(evaluateCommandPolicy("sudo rm -rf /").reason).toBe("Refusing sudo destructive removal");
    expect(evaluateCommandPolicy("timeout 600 sudo rm -rf /").reason).toBe("Refusing sudo destructive removal");
  });

  it("judges a remote session the same way", () => {
    for (const command of ["rm -rf /", "rm -r -f ~", "rm -rf /usr"]) expect(evaluateCommandPolicy(command, REMOTE).action, command).toBe("block");
    for (const command of ["rm -rf /tmp/x", "rm -rf /srv/work/clone"]) expect(evaluateCommandPolicy(command, REMOTE).action, command).toBe("allow");
  });

  it("still refuses a heredoc that holds a real root removal, whatever it is fed to", () => {
    // The text is read, not parsed: a heredoc fed to `cat` and one fed to `sh` look alike, so a root removal in either is refused.
    expect(evaluateCommandPolicy("cat <<'EOF'\nrm -rf /\nEOF").action).toBe("block");
  });

  it("keeps the other disk-destructive commands refused, wherever they sit", () => {
    for (const command of REFUSED_DISK_COMMANDS) {
      expect(evaluateCommandPolicy(command), command).toEqual({ action: "block", reason: "Refusing disk-destructive command" });
    }
    expect(evaluateCommandPolicy("dd if=/dev/zero of=./image.bin bs=1M count=1").action).toBe("allow");
  });
});
