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

  // `{}` is what find passes on: from a protected start that is the start itself, or everything below it.
  it.each([
    "find ~ -exec rm -rf {} +",
    "find ~ -exec rm -rf {} \\;",
    "find ~/ -exec rm -r '{}' \\;",
    "find \"$HOME\" -exec rm -rf \\{\\} +",
    "find / -mindepth 1 -exec rm -rf {} +",
    "find /usr -exec rm -rf {} +",
    "find /var/ -maxdepth 1 -type f -exec rm -rf {} +",
    "find ./build ~ -exec rm -rf {} +",
    "find ~ -mindepth 2 -exec rm -rf {} +",
    "find ~ -type d -exec rm -rf {} +",
    "find ~ -type f -mtime +30 -exec rm -rf {} +",
    "find ~ ! -name keep -exec rm -rf {} +",
    "find ~ -name '*' -exec rm -rf {} +",
    "find ~ -name '.*' -exec rm -rf {} +",
    "find ~ -path '*/keep' -prune -o -exec rm -rf {} +",
    "find ~ -ok rm -rf {} \\;",
    // Where the home is, is not known, so a path written another way narrows nothing.
    "find ~ -path '/*' -exec rm -rf {} +",
    "find ~ -path '/home/*' -exec rm -rf {} +",
    "find ~ -path \"$HOME/*\" -exec rm -rf {} +",
    "find ~ -path \"${HOME}/*\" -exec rm -rf {} +",
    "find \"$HOME\" -path '~/*' -exec rm -rf {} +",
    "find ~ ! -path '/home/agent/keep' -exec rm -rf {} +",
    "find ~ -name '?*' -exec rm -rf {} +",
    "find -- ~ -exec rm -rf {} +",
    "find -H -- / -exec rm -rf {} +",
    "find ~ -execdir rm -rf {} +",
    "find ~ -exec rm -rf {} + -exec true \\;",
    "find /home -exec rm -rf {}/projects \\;",
    "find ~ -exec env rm -rf {} +",
    "find ~ -exec bash -c 'rm -rf {}' \\;",
    "bash -c 'find ~ -exec rm -rf {} +'",
    "ls; (find ~ -exec rm -rf {} +)",
  ])("refuses %j, which removes what it starts from", (command) => {
    expect(evaluateCommandPolicy(command).action).toBe("block");
  });

  it("names sudo where a find runs under it, or runs it", () => {
    for (const command of ["sudo find / -exec rm -rf {} +", "find ~ -exec sudo rm -rf {} +"]) {
      expect(evaluateCommandPolicy(command).reason, command).toContain("sudo");
    }
  });

  it.each([
    "find ./build -exec rm -rf {} +",
    "find . -exec rm -rf {} +",
    "find ~/project -exec rm -rf {} +",
    "find /tmp -mindepth 1 -exec rm -rf {} +",
    "find /srv/work/clone -exec rm -rf {} \\;",
    "find ~ -name node_modules -prune -exec rm -rf {} +",
    "find ~ -type d -name __pycache__ -exec rm -rf {} +",
    "find / -xdev -name '*.core' -exec rm -rf {} \\;",
    "find ~ -maxdepth 0 -name other -exec rm -rf {} +",
    "find ~ -type l -exec rm -rf {} +",
    "find ~ -exec rm -rf {}/.cache \\;",
    "find ~ -exec grep -l x {} +",
    "find ~ -exec rm {} +",
    "find ~ -name '???' -exec rm -rf {} +",
    "find ~ -path \"$HOME/.cache/*\" -exec rm -rf {} +",
    "find ~ -path '*/target' -prune -exec rm -rf {} +",
    "find -- ./build -exec rm -rf {} +",
  ])("allows %j, which takes nothing protected", (command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  // An escape stands for the character itself, and a brace in a class may be what the class leaves out.
  it.each([
    "find ~ -name '\\.*' -exec rm -rf {} +",
    "find ~ -name '[!{]*' -exec rm -rf {} +",
    "find ~ -name '*[!}{]' -exec rm -rf {} +",
    "find ~ -name '[!]]*' -exec rm -rf {} +",
    "find ~ -name '[!\\]]*' -exec rm -rf {} +",
    "find ~ -name '[!a\\]]*' -exec rm -rf {} +",
    "find ~ -mindepth 9 -exec rm -rf {} +",
    "find /dev -exec dd if=/dev/zero of={} \\;",
    "find ~ -exec bash -c \\$\\'\\\\162m\\'\\ -rf\\ {} \\;",
    "find ~ -exec bash -c \"$'\\\\162m' -rf {}\" \\;",
  ])("refuses %j", (command) => {
    expect(evaluateCommandPolicy(command).action).toBe("block");
  });

  it.each(["find ~ -name '\\*' -exec rm -rf {} +", "find ~ -name '{*' -exec rm -rf {} +"])("allows %j, which picks odd names", (command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  // `-delete` removes what it reaches, like an `-exec rm -r {}` there.
  it.each([
    "find ~ -delete",
    "find ~/ -delete",
    "find / -mindepth 1 -delete",
    "find /usr -type f -delete",
    "find ~ -type f -mtime +30 -delete",
    "find ~ -type d -empty -delete",
    // The test comes after the action, so it narrows nothing.
    "find ~ -delete -name '*.pyc'",
    // `-delete` turns `-depth` on, under which `-prune` leaves nothing out.
    "find ~ -name node_modules -prune -o -delete",
    "find ~ \\-delete",
    "find ~ '-delete'",
    "bash -c 'find ~ -delete'",
    "find . -exec find ~ -delete \\;",
    "find ~ -exec find {} -delete \\;",
    "sh -c 'find \"$0\" -delete' ~",
    "find / -maxdepth 1 -name etc -delete",
  ])("refuses %j, which deletes what it starts from", (command) => {
    expect(evaluateCommandPolicy(command).action).toBe("block");
  });

  it.each([
    "find ./build -delete",
    "find /tmp -mtime +7 -delete",
    "find ~/project -type f -delete",
    "find ~ -name '*.pyc' -delete",
    "find ~ \\( -name '*.o' -o -name '*.a' \\) -delete",
    "find ~ -type l -delete",
    "find ~ -name node_modules -prune -o -name '*.tmp' -delete",
    "find / -xdev -name '*.core' -delete",
  ])("allows %j, which deletes only what it picks", (command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  // The words after a shell's script are its `$0`, `$1`, `$@`.
  it.each([
    "find ~ -exec sh -c 'rm -rf \"$0\"' {} \\;",
    "find ~ -exec sh -c 'rm -rf \"$@\"' _ {} +",
    "find / -exec bash -c 'rm -rf -- \"${1:?}\"' bash {} \\;",
    "find /usr -exec sh -c 'rm -rf $*' sh {} +",
    "sh -c 'rm -rf \"$0\"' /",
    "bash -c 'rm -rf \"$@\"' _ /tmp/x /usr",
    "bash -c \"rm -rf \\$1\" _ ~",
    "sudo sh -c 'rm -rf \"$1\"' _ /etc",
    "runuser app -c 'rm -rf /'",
    "find ~ -exec sh -c 'rm -rf \"${0%/}\"' {} \\;",
    `sh -c "# don't\nrm -rf \\"\\$0\\"; true" /`,
    "runuser -u app -- rm -rf /",
    "runuser --user=app sh -c 'rm -rf /'",
    "sudo runuser -u app -- find ~ -delete",
  ])("refuses %j, which hands a shell what is removed", (command) => {
    expect(evaluateCommandPolicy(command).action).toBe("block");
  });

  it.each([
    "find ./build -exec sh -c 'rm -rf \"$0\"' {} \\;",
    "find ~ -name '*.pyc' -exec sh -c 'rm -rf \"$@\"' _ {} +",
    "find ~ -exec sh -c 'rm -rf \"$0\"/.cache' {} \\;",
    "find ~ -exec sh -c 'echo \"$0\"; rm -rf /tmp/x' {} \\;",
    "sh -c 'rm -rf \"$1\"' _ /tmp/x",
    "sh -c \"echo 'rm -rf \\$0'\" /",
    "sh -c 'rm -rf \"$$0\"' /",
    "sh -c 'rm -rf \"${1:+/tmp/x}\"' _ /",
    "runuser -u app -- grep -c \"rm -rf /\" /tmp/log",
    "runuser -u app -- rm -rf /tmp/x",
  ])("allows %j, which removes nothing protected", (command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  // A name or path test can pick a protected place from a `find` that starts above it.
  it.each([
    "find / -maxdepth 1 -name etc -exec rm -rf {} +",
    "find / -name etc -exec rm -rf {} +",
    "find / -maxdepth 1 -iname ETC -exec rm -rf {} +",
    "find / -maxdepth 1 -name 'e*' -exec rm -rf {} +",
    "find / -path '/usr/*' -exec rm -rf {} +",
    "find / -path /etc/passwd -exec rm -rf {} \\;",
    "find /usr -name lib -exec rm -rf {} +",
    "find /home -path '/home/*/*' -exec rm -rf {} +",
    "find / -path '/var/*' -exec rm -rf {} +",
    "find /* -name ssh -exec rm -rf {} +",
    `find ${Array.from({ length: 8 }, (_, i) => `/usr/d${i}`).join(" ")} /etc -path '/etc*' -exec rm -rf {} +`,
    // A wildcard in the start stands for the place itself.
    "find /* -name etc -exec rm -rf {} +",
    "find /usr/* -maxdepth 0 -name lib -exec rm -rf {} +",
    // A start too long to expand: the tests are not read.
    `find /{usr,${"a,".repeat(30_000)}b} -name zzz -delete`,
  ])("refuses %j, which picks a protected place", (command) => {
    expect(evaluateCommandPolicy(command).action).toBe("block");
  });

  it.each([
    "find / -name node_modules -prune -exec rm -rf {} +",
    "find / -path '*/target' -prune -exec rm -rf {} +",
    "find /usr -name __pycache__ -exec rm -rf {} +",
    "find /etc -name '*.bak' -delete",
    "find /home -path '*/.cache/*' -exec rm -rf {} +",
    "find / -name etc -exec rm -rf {}/app/cache \\;",
    "find / -maxdepth 1 -mindepth 2 -name etc -exec rm -rf {} +",
    `find ${Array.from({ length: 12 }, (_, i) => `/usr/d${i}`).join(" ")} -name '*.pyc' -exec rm -rf {} +`,
  ])("allows %j, which picks nothing protected", (command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  // Looking for what a test could pick takes nothing from the work there is for what is below the starts.
  const numbered = (count: number, line: (i: number) => string) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  it.each([
    ["17 finds that delete by extension", numbered(17, (i) => `find / -xdev -type f -name '*.e${i}' -delete`)],
    ["one find with 69 names", `find / -xdev \\( ${Array.from({ length: 69 }, (_, i) => `-name '*.e${i}'`).join(" -o ")} \\) -delete`],
    ["200 finds from /", numbered(200, (i) => `find / -name x${i} -exec rm -rf {} +`)],
    ["250 finds from /var and /opt", numbered(250, (i) => `find /var /opt -name '*.log${i}' -delete`)],
    ["many finds, then one from a home", `${numbered(40, (i) => `find / -name x${i} -delete`)}\nfind ~ -name '*.pyc' -delete`],
  ])("allows %s", (_name, command) => {
    expect(evaluateCommandPolicy(command)).toEqual({ action: "allow" });
  });

  const EIGHT_STARTS = Array.from({ length: 8 }, (_, i) => `/usr/d${i}`).join(" ");
  const finds = (count: number, find: (i: number) => string) => Array.from({ length: count }, (_, i) => find(i)).join("; ");

  // Each of these would stall the hook handler were its tests tried, or its commands judged, without a bound. A plain
  // `rm` of what is found is not refused, so nothing cuts the reading short.
  it.each([
    ["many starts and actions", "allow", `find ${Array.from({ length: 5_000 }, (_, i) => `/usr/d${i}`).join(" ")} ${"-name x -exec rm {} \\; ".repeat(5_000)}`],
    ["many actions from a home", "allow", `find ~ ${"-exec rm {} \\; ".repeat(20_000)}`],
    ["unclosed home variables", "allow", `find ~ -name '${"${HOME:".repeat(100_000)}' -exec rm {} +`],
    ["a long start", "allow", `find /usr${"/.".repeat(100_000)} ${"-path '*a*b' ".repeat(55)}-exec rm {} +`],
    ["a start of many slashes", "allow", `find /usr${"/".repeat(200_000)}x -exec rm {} +`],
    ["a long test on many starts", "allow", `find ${EIGHT_STARTS} -name '${"*?".repeat(3_000)}x' -exec rm {} +`],
    ["many finds with long tests", "allow", finds(200, (i) => `find ${EIGHT_STARTS} -name '${"*?".repeat(1_600)}${i}' -exec rm {} +`)],
    ["a long command on many starts", "block", `find ${EIGHT_STARTS} -exec rm ${"a ".repeat(200_000)}{} \\;`],
    ["a long start in many places of a command", "block", `find /usr${"/.".repeat(50_000)} -exec rm ${"{}/a ".repeat(25_000)}\\;`],
    ["a long command that hands what it finds to a nested one", "allow", `find ${EIGHT_STARTS} -exec rm ${"a ".repeat(100_000)}find -exec {} \\;`],
    ["the same long command many times over", "allow", `find ${EIGHT_STARTS} ${`-exec rm ${"a ".repeat(50)}{} \\; `.repeat(3_500)}`],
    ["a long command that destroys nothing", "allow", `find ${EIGHT_STARTS} -exec echo ${"a ".repeat(100_000)}{} \\;`],
    ["very many -delete words", "block", `find ~ -name x ${"-delete ".repeat(50_000)}`],
    ["very many finds that delete", "allow", finds(2_000, () => "find ~ -name x -delete")],
    ["very many finds that may pick a protected place", "block", finds(2_000, (i) => `find / -name x${i} -exec rm -rf {} +`)],
    ["very long brace starts", "block", `find /{usr,${"a,".repeat(60_000)}b} -name zzz -delete`],
    ["very many patterns for starts", "allow", `find ${Array.from({ length: 5_000 }, (_, i) => `/u*${i}`).join(" ")} -name x -exec rm {} +`],
    ["many starts and many different actions", "block", `find ${Array.from({ length: 2_000 }, (_, i) => `/usr/d${i}`).join(" ")} ${Array.from({ length: 2_000 }, (_, i) => `-name x -exec rm -v${i} {} \\;`).join(" ")}`],
    ["very many shell parameters", "allow", `sh -c '${'"$@" '.repeat(100_000)}' ${"a ".repeat(100_000)}`],
    ["very many scripts with parameters", "allow", finds(2_000, (i) => `sh -c 'echo $1 $1' _ ${"b".repeat(200)}${i}`)],
  ])("reads a find with %s quickly", (_name, action, command) => {
    const started = performance.now();
    expect(evaluateCommandPolicy(command).action).toBe(action);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 30_000);

  it("takes the actions of finds whose tests are too much to try as reached", () => {
    const long = (count: number) => finds(count, (i) => `find ~ -name '${"*?".repeat(1_600)}${i}' -exec rm -rf {} +`);
    expect(evaluateCommandPolicy(long(1)).action).toBe("allow");
    expect(evaluateCommandPolicy(long(100)).action).toBe("block");
    expect(evaluateCommandPolicy(finds(100, (i) => `find ~ -name dir${i} -prune -exec rm -rf {} +`)).action).toBe("allow");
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
