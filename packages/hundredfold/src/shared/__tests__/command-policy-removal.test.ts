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
    expect(evaluateCommandPolicy("sudo bash -c 'rm -rf /'").reason).toBe("Refusing sudo destructive removal");
    expect(evaluateCommandPolicy("bash -c 'sudo rm -rf /'").reason).toBe("Refusing sudo destructive removal");
  });

  it("follows scripts within scripts only so far, and quickly", () => {
    const nested = (depth: number): string => (depth === 0 ? "rm -rf /" : `eval ${nested(depth - 1)}`);
    expect(evaluateCommandPolicy(nested(5)).action).toBe("block");
    expect(evaluateCommandPolicy(nested(6)).action).toBe("allow");
    const long = `bash -c 'echo ok'\n`.repeat(5_000) + `${"eval ".repeat(5_000)}ls\n${"env -S a ".repeat(5_000)}ls`;
    const started = performance.now();
    expect(evaluateCommandPolicy(long).action).toBe("allow");
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("reads very many ANSI-C strings quickly", () => {
    const long = `${"bash -c $'echo \\'a\\''\n".repeat(2_000)}${"$'\\'".repeat(20_000)}`;
    const started = performance.now();
    expect(evaluateCommandPolicy(long).action).toBe("allow");
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  // Rewritten, this is long enough to overflow a scanner, which must not undo the refusal of the text as written.
  it("still refuses a huge command whose rewriting cannot be read", () => {
    const command = `bash -c '${"r" + "m"} -rf /'; echo $'${"\\'".repeat(3_000_000)}'`;
    expect(evaluateCommandPolicy(command).action).toBe("block");
  }, 30_000);

  // The scanners overflow on a command this large, and a caller that got the throw might run it.
  it("refuses a command too large to read", () => {
    const command = `bash -c '${"r" + "m"} -rf /'; echo ${"''\\'".repeat(3_000_000)}`;
    expect(evaluateCommandPolicy(command)).toEqual({ action: "block", reason: expect.stringContaining("could not read") });
  }, 60_000);

  it("reads very many `find` actions and substitutions quickly", () => {
    const long = `find . ${"-exec true ".repeat(20_000)}\n${'echo "$(ls)" `ls`\n'.repeat(3_000)}`;
    const started = performance.now();
    expect(evaluateCommandPolicy(long).action).toBe("allow");
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  // A throw in the hook would let the command run, so more here-strings than a call takes arguments must not cause one.
  it("answers a line of very many here-strings", () => {
    expect(evaluateCommandPolicy(`sh ${"<<<x ".repeat(150_000)}`).action).toBe("allow");
  });

  // Bash does not continue a comment: the line below one that ends in a backslash still runs.
  it.each(REFUSED_REMOVALS)("refuses %j below a comment ending in a backslash", (removal) => {
    for (const comment of ["# note \\", "echo ok # note \\", "ls;# note \\", "# don't \\", "# don't"]) {
      expect(evaluateCommandPolicy(`${comment}\n${removal}`).action, comment).toBe("block");
    }
  });

  it("is not misled about where a comment is by quotes on other lines", () => {
    for (const command of [
      // A string that closes on the comment's own line, and an apostrophe in a heredoc above it.
      'echo "a\nb" # x" \\\nrm -rf /',
      "cat <<'EOF'\nit's\nEOF\n# note \\\nrm -rf /",
      "cat <<'EOF'\nit's\nEOF\nrm -rf \"a;b\" /",
      // Two backslashes are one literal backslash, which continues nothing.
      "echo a\\\\\nrm -rf /",
      // A `#` in a string that opened on an earlier line is no comment, and the line after it still continues.
      'rm -rf "a\nb # x" \\\n/',
    ]) expect(evaluateCommandPolicy(command).action, command).toBe("block");
  });

  it("still reads a continued line as one command", () => {
    for (const command of ["rm -rf \\\n/", "rm \\\n  -rf \\\n  /usr", 'echo "issue #1" \\\n&& rm -rf \\\n/', "echo a#b \\\n; rm -r \\\n-f /", "echo a\\\\\\\nb; rm -rf /"]) {
      expect(evaluateCommandPolicy(command).action, command).toBe("block");
    }
    for (const command of ["echo \\\nrm -rf /", 'echo "issue #1" \\\nrm -rf /', "echo a#b \\\nrm -rf /", "echo \\# \\\nrm -rf /", "echo a\\\\\\\nrm -rf /"]) {
      expect(evaluateCommandPolicy(command).action, command).toBe("allow");
    }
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
