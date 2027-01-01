import { describe, expect, it } from "vitest";
import { evaluateCommandPolicy, evaluateWritePathPolicy } from "../command-policy.js";
import { NAMES } from "../codename.js";
import { REMOTE_STAGE_DIR_NAME } from "../remote-target.js";

const USER_HOME = "/home/agent";
const MOUNT = "/mnt/gateway-home";
const GATEWAY_HOME = "/srv/gateway/instance";
const REMOTE = { remoteMountRoot: MOUNT, gatewayHome: GATEWAY_HOME, remoteHome: USER_HOME };
/** A mount under the remote user's home, for the `~` and `$HOME` spellings. */
const HOME_MOUNT = { ...REMOTE, remoteMountRoot: `${USER_HOME}/gateway` };
const HOME_VAR = `${NAMES.upper}_HOME`;
const DB = `${MOUNT}/sessions/registry.db`;
const STAGE = `${USER_HOME}/${REMOTE_STAGE_DIR_NAME}/sessions/abc/sessions/registry.db`;

const actionOf = (command: string, opts = REMOTE) => evaluateCommandPolicy(command, opts).action;

describe("remote live-database refusal", () => {
  it.each([
    `sqlite3 ${DB}`,
    `sqlite3 -readonly ${DB} "select 1"`,
    `sqlite3 "${DB}" .tables`,
    `sqlite3 'file:${DB}?mode=ro&immutable=1'`,
    `python3 -c "import sqlite3; sqlite3.connect('${DB}')"`,
    `python3 -c "import sqlite3; sqlite3.connect(\\"${DB}\\")"`,
    `python3 - <<'EOF'\nimport sqlite3\nsqlite3.connect("${DB}")\nEOF`,
    `node -e 'new (require("better-sqlite3"))("${DB}")'`,
    `cp ${DB} /tmp/copy.db`,
    `cp ${DB}-wal ${DB}-shm /tmp/`,
    `cat ${MOUNT}/sessions/registry.db-journal`,
    `cp ${DB}* /tmp/`,
    `cp ${DB}{,-wal,-shm} /tmp/`,
    `cp "${MOUNT}"/sessions/registry.db /tmp/`,
    `sqlite3 ${MOUNT}/knowledge/../sessions/registry.db`,
    `curl -F f=@${DB} http://127.0.0.1:1234/upload`,
    `cd /tmp && sqlite3 ${DB}`,
    `true; echo $(sqlite3 ${DB} .dump)`,
    `sqlite3 ${GATEWAY_HOME}/sessions/registry.db`,
    `sqlite3 ${STAGE}`,
    `sqlite3 ~/${REMOTE_STAGE_DIR_NAME}/sessions/abc/sessions/registry.db`,
    `sqlite3 "$HOME/${REMOTE_STAGE_DIR_NAME}/sessions/abc/sessions/registry.db"`,
    `sqlite3 $${HOME_VAR}/sessions/registry.db`,
    `sqlite3 "\${${HOME_VAR}}/sessions/registry.db"`,
    `sqlite3 "$${HOME_VAR}"/sessions/registry.db`,
    `sqlite3 "\${${HOME_VAR}:-$HOME/.instance}/sessions/registry.db"`,
    `export ${HOME_VAR}=${MOUNT}; sqlite3 $${HOME_VAR}/sessions/registry.db`,
    // An assignment that does not change what the path expands to.
    `${HOME_VAR}=/tmp/demo sqlite3 $${HOME_VAR}/sessions/registry.db`,
    `sqlite3 $${HOME_VAR}/sessions/registry.db; ${HOME_VAR}=/tmp/demo hundredfold start`,
    `${HOME_VAR}=$${HOME_VAR} sqlite3 $${HOME_VAR}/sessions/registry.db`,
    `export ${HOME_VAR}="$${HOME_VAR}"; sqlite3 $${HOME_VAR}/sessions/registry.db`,
    `env | grep ${HOME_VAR}=; sqlite3 $${HOME_VAR}/sessions/registry.db`,
    // A default is a path the command may well use.
    `sqlite3 "\${DB:-${DB}}"`,
    `sqlite3 ${MOUNT}/sessions/\${NAME:-registry}.db`,
    // A quote in a comment, or one left open, must not hide the next line.
    `ssh gateway uptime # check it's up\nsqlite3 ${DB} .tables`,
    `ssh gateway uptime # say "hello\nsqlite3 ${DB}`,
    `ssh gateway echo $'it\\'s'\nsqlite3 ${DB}`,
    // `\\'` ends no `$'…'`, so what follows the string runs here.
    `ssh gateway echo $'\\'' ; sqlite3 ${DB} ; echo ''\\'`,
    `# don't\nssh gateway echo $'\n\\'' ; sqlite3 ${DB} ; echo ''\\'`,
    // Quotes inside a script handed over as `$'…'`.
    `bash -c $'cd \\'${MOUNT}/sessions\\' && sqlite3 registry.db'`,
    `echo 'a$' # don't\nssh gateway echo $'\n\\'' ; sqlite3 ${DB} ; echo ''\\'`,
    `x="$(bash -c $'cd \\'${MOUNT}/sessions\\' && sqlite3 registry.db')"`,
    // An escaped space starts no comment, so the next command still runs.
    `echo a\\ #b; sqlite3 ${DB}`,
    // The local shell opens what is redirected, though an ssh's words name files on its target.
    `>${DB} ssh gateway true`,
    `2>${DB} ssh gateway true`,
    `<${DB} ssh gateway 'cat > copy.db'`,
    `ssh gateway true >${DB}`,
    `ssh gateway true > "${DB}"`,
    `ssh gateway true>${DB}`,
    `cd ${MOUNT}/sessions && >registry.db ssh gateway true`,
    `cd ${MOUNT}/sessions && >registry.db grep x notes.md`,
    // `$$'…'` is an ordinary quote after the shell's number, so the `;` behind it still ends the command.
    `echo $$'\\'' #x' ; sqlite3 ${DB}`,
    // A wrapper runs here whatever it launches, so what it names is opened on this host.
    `flock ${DB} ssh gateway true`,
    `time -o ${DB} ssh gateway true`,
    `timeout 30 flock -w 5 ${DB} ssh gateway uptime`,
    `cd ${MOUNT}/sessions && flock registry.db ssh gateway true`,
    `cd ${MOUNT}/sessions && flock registry.db grep -c x notes.txt`,
  ])("refuses %s", (command) => {
    const decision = evaluateCommandPolicy(command, REMOTE);
    expect(decision.action).toBe("block");
    expect(decision.reason).toContain(`docs/remote-execution.md, "Querying the registry from a remote host"`);
  });

  it.each([
    `sqlite3 ~/gateway/sessions/registry.db`,
    `sqlite3 $HOME/gateway/sessions/registry.db`,
    `sqlite3 "\${HOME}/gateway/sessions/registry.db"`,
    `sqlite3 "$HOME"/gateway/sessions/registry.db`,
  ])("refuses a mount under the remote home spelled as %s", (command) => {
    expect(actionOf(command, HOME_MOUNT)).toBe("block");
  });

  // A subshell in a backtick substitution, two shells down.
  it.each([
    `bash -c $'bash -c "x=\\\\"\\\\\`(cd ${MOUNT}/sessions && sqlite3 registry.db)\\\\\`\\\\""'`,
    `sh -c "bash -c \\$'x=\\"\\\`(cd ${MOUNT}/sessions && sqlite3 registry.db)\\\`\\"'"`,
  ])("refuses a relative open in backticks: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  // The backticks or the heredoc remove one more level of escapes than the quotes show.
  it.each([
    `x=\`bash -c "bash -c \\\\$'cd ${MOUNT}/sessions && sqlite3 registry.db'"\``,
    `\`hundredfold grant run -- bash -c "bash -c \\\\$'cd ${MOUNT}/sessions && sqlite3 registry.db'"\``,
    `bash <<EOF\nbash -c "bash -c \\\\$'cd ${MOUNT}/sessions && sqlite3 registry.db'"\nEOF`,
    `bash -c "bash <<EOF\nbash -c \\\\$'cd ${MOUNT}/sessions && sqlite3 registry.db'\nEOF"`,
  ])("refuses a relative open two shells down in what is unescaped first: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  // Other ways a command hands a script to a shell.
  it.each([
    (script: string) => `flock /tmp/l -c '${script}'`,
    (script: string) => `flock -w 5 /tmp/l --command '${script}'`,
    (script: string) => `env -S "bash -c '${script}'"`,
    (script: string) => `runuser app -c '${script}'`,
    (script: string) => `runuser -l app -c '${script}'`,
    (script: string) => `runuser -u app -- bash -c '${script}'`,
    (script: string) => `runuser --user=app bash -c '${script}'`,
    (script: string) => `runuser -u app -- bash <<< '${script}'`,
    (script: string) => `bash <<< '${script}'`,
    (script: string) => `sh -e <<<'${script}'`,
    (script: string) => `bash -s -- x <<< '${script}'`,
    (script: string) => `find . -exec flock /tmp/l -c '${script}' \\;`,
  ])("refuses a relative open handed over like %s", (carried) => {
    expect(actionOf(carried(`cd ${MOUNT}/sessions && sqlite3 registry.db`))).toBe("block");
  });

  it.each([
    `flock /tmp/l -c 'ssh gateway "cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db .tables"'`,
    `env -S "ssh gateway 'cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db'"`,
    `runuser app -c 'ssh gateway "cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db"'`,
    `bash <<< 'ssh gateway "cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db"'`,
    `bash <<< 'cd /tmp && sqlite3 registry.db'`,
    `runuser -u app -- bash -c 'ssh gateway "cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db"'`,
    // The here-string is the input of a script named otherwise, not a script.
    `bash run.sh <<< 'cd ${MOUNT}/sessions && sqlite3 registry.db'`,
    `bash -c 'cat' <<< 'cd ${MOUNT}/sessions && sqlite3 registry.db'`,
  ])("allows %s", (command) => {
    expect(actionOf(command)).toBe("allow");
  });

  it("still takes `runuser` for the command that names the registry", () => {
    expect(actionOf(`cd ${MOUNT}/sessions && runuser -u app -- grep x registry.db`)).toBe("block");
  });

  it("judges very many scripts handed over without stalling", () => {
    const many = (script: (i: number) => string) => Array.from({ length: 1_000 }, (_, i) => script(i)).join("; ");
    for (const command of [
      many((i) => `flock /tmp/l -c 'echo ${i}'`),
      many((i) => `env -S "bash -c 'echo ${i}'"`),
      many((i) => `runuser app -c 'echo ${i}'`),
      `bash ${"<<< 'echo a' ".repeat(5_000)}`,
    ]) {
      const started = performance.now();
      expect(actionOf(command)).toBe("allow");
      expect(performance.now() - started).toBeLessThan(5_000);
    }
  }, 30_000);

  // What these run is not followed; they are refused by reading the quotes loosely.
  it.each([
    `bash -c 'su app -c $'\\''(cd ${MOUNT}/sessions; sqlite3 registry.db)'\\'''`,
    `bash -c 'echo $'\\''(cd ${MOUNT}/sessions; sqlite3 registry.db)'\\'' | bash'`,
    `bash -c $'c=$\\'{ cd ${MOUNT}/sessions && sqlite3 registry.db; }\\'; eval "$c"'`,
    `bash -c 'ssh gateway true; su app -c $'\\''(cd ${MOUNT}/sessions; sqlite3 registry.db)'\\'''`,
  ])("still refuses a relative open handed to a runner that is not followed: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    "sqlite3 /tmp/x.db",
    "sqlite3 /srv/agents/main/app/data/app.db 'select 1'",
    "sqlite3 ./dev.db",
    "sqlite3 ~/projects/app/dev.db",
    `cat ${MOUNT}/knowledge/notes.md`,
    `ls ${MOUNT}/sessions`,
    `cat ${MOUNT}/docs/x.db.md`,
    `ls ${MOUNT}/knowledge # not ${DB}`,
    `export ${HOME_VAR}=/tmp/demo; sqlite3 $${HOME_VAR}/sessions/registry.db`,
    `${HOME_VAR}=$(mktemp -d); sqlite3 "$${HOME_VAR}/sessions/registry.db"`,
  ])("allows %s", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `ssh gateway "sqlite3 -readonly ${GATEWAY_HOME}/sessions/registry.db 'select 1'"`,
    `ssh -o BatchMode=yes agent@gateway sqlite3 -readonly ${GATEWAY_HOME}/sessions/registry.db .tables`,
    `timeout 30 ssh gateway 'sqlite3 ~/instance/sessions/registry.db ".backup /tmp/snap.db"'`,
    `flock /tmp/ssh.lock ssh gateway 'sqlite3 ~/instance/sessions/registry.db .tables'`,
    `DB=${GATEWAY_HOME}/sessions/registry.db timeout 30 ssh gateway uptime`,
    // A string ending in `$` is no opener of a `$'…'`, in the ssh's own script or around it.
    `ssh gateway "grep 'x$' log; sqlite3 ${GATEWAY_HOME}/sessions/registry.db \\"select id from sessions where title = 'a'\\""`,
    `ssh gateway "ps aux | grep 'node$' ; bash -lc \\"cd /srv/app && sqlite3 ${GATEWAY_HOME}/sessions/registry.db .tables\\" ; echo 'ok'"`,
    `# don't\nssh gateway "grep 'x$' log; sqlite3 ${GATEWAY_HOME}/sessions/registry.db \\"select id from sessions where title = 'a'\\""`,
    `ssh gateway 'cat log |\ngrep x$' ; ssh gateway "sqlite3 ${GATEWAY_HOME}/sessions/registry.db \\"select 'a'\\""`,
    `hundredfold grant run -- ssh gateway $'sqlite3 ${GATEWAY_HOME}/sessions/registry.db \\'select 1\\' && date'`,
    `hundredfold grant run -- ssh gateway "grep 'x$' log; sqlite3 ${GATEWAY_HOME}/sessions/registry.db \\"select 'a'\\""`,
  ])("allows the query run on the gateway host: %s", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `ssh gateway-host "sqlite3 -readonly ~/.hundredfold/sessions/registry.db 'select ...'"`,
    `ssh gateway-host "sqlite3 -readonly ~/.hundredfold/sessions/registry.db \\"vacuum into '/tmp/registry-snapshot.db'\\""`,
    "scp gateway-host:/tmp/registry-snapshot.db . && ssh gateway-host rm /tmp/registry-snapshot.db",
    "scp gateway-host:/var/tmp/registry-snapshot.db . && ssh gateway-host rm /var/tmp/registry-snapshot.db",
    "sqlite3 registry-snapshot.db 'select 1'",
  ])("allows the documented safe route when both hosts share a user name: %s", (command) => {
    const sameUser = { ...REMOTE, gatewayHome: `${USER_HOME}/.hundredfold` };
    expect(evaluateCommandPolicy(command, sameUser)).toEqual({ action: "allow" });
  });

  it.each([
    // A glob in the stem, in the extension, as a class or bare, and one in a directory.
    `sqlite3 ${MOUNT}/sessions/reg*.d?`,
    `sqlite3 ${MOUNT}/sessions/*.db`,
    `sqlite3 ${MOUNT}/sessions/registry.d?`,
    `sqlite3 ${MOUNT}/sessions/registry.d[b]`,
    `sqlite3 ${MOUNT}/sessions/registry.*`,
    `sqlite3 ${MOUNT}/sessions/registry.d{b,x}`,
    `sqlite3 ${MOUNT}/sessions/{notes,registry.d?}`,
    `sqlite3 ${MOUNT}/sessions/registry.d[[:lower:]]`,
    `sqlite3 ${MOUNT}/sessions/registry.d{a..c}`,
    `sqlite3 ${MOUNT}/sessions/*`,
    `sqlite3 ${MOUNT}/s*s/registry.d?`,
    `sqlite3 /mnt/*/sessions/registry.d?`,
    `cp ${MOUNT}/sessions/registry.d?-wal /tmp/`,
    `sqlite3 ${GATEWAY_HOME}/sessions/registry.d?`,
    `sqlite3 "$${HOME_VAR}"/sessions/registry.d?`,
    `sqlite3 $${HOME_VAR}/sessions/*`,
    `sqlite3 ~/${REMOTE_STAGE_DIR_NAME}/sessions/abc/sessions/registry.d?`,
    `sqlite3 ~/${REMOTE_STAGE_DIR_NAME}/sessions/*/sessions/*`,
  ])("refuses a glob the shell can expand to the registry: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `cd ${MOUNT}/sessions && sqlite3 registry.db`,
    `cd ${MOUNT}/sessions; sqlite3 ./registry.db .tables`,
    `cd ${MOUNT}/sessions\nsqlite3 registry.d?`,
    `cd ${MOUNT}/sessions && sqlite3 *`,
    `cd ${MOUNT}/sessions && sqlite3 [r]egistry.d?`,
    `cd ${MOUNT}/sessions && sqlite3 {registry,notes}.d?`,
    `cd ${MOUNT}/sessions && cp registry.db /tmp/`,
    `cd ${MOUNT}/sessions && sqlite3 'file:registry.db?mode=ro'`,
    `cd ${MOUNT}/sessions && python3 -c "import sqlite3; sqlite3.connect('registry.db')"`,
    `cd ${MOUNT} && sqlite3 sessions/registry.db`,
    `cd ${MOUNT} && cd sessions && sqlite3 registry.db`,
    `cd ${MOUNT}/knowledge && sqlite3 ../sessions/registry.db`,
    `cd ${MOUNT}/workflows && sqlite3 other.db`,
    `cd ${MOUNT}/sess* && sqlite3 registry.db`,
    `cd -P -- "${MOUNT}/sessions" 2>/dev/null && sqlite3 registry.db`,
    `pushd ${MOUNT}/sessions && sqlite3 registry.db`,
    `cd "$${HOME_VAR}" && sqlite3 sessions/registry.db`,
    `cd "\${${HOME_VAR}:-$HOME/.instance}/sessions" && sqlite3 registry.db`,
    `cd $${HOME_VAR}/sessions && sqlite3 registry.db`,
    `(cd ${MOUNT}/sessions && sqlite3 registry.db)`,
    // A subshell's cd ends with it, so the outer directory still counts.
    `cd ${MOUNT}/sessions; (cd /tmp && ls); sqlite3 registry.db`,
    // Only one of the two ran, and the text does not say which.
    `cd ${MOUNT}/sessions || cd /tmp; sqlite3 registry.db`,
    `bash -lc 'cd ${MOUNT}/sessions && sqlite3 registry.db'`,
    `cd ${MOUNT}/sessions && bash -c "sqlite3 registry.db"`,
    `timeout 10 bash -c 'cd ${MOUNT}/sessions && sqlite3 registry.db'`,
    `cd ${MOUNT}/sessions && python3 - <<'EOF'\nimport sqlite3\nc = sqlite3.connect("file:registry.db?mode=ro", uri=True)\nEOF`,
    `n="$(cd ${MOUNT}/sessions && sqlite3 registry.db 'select 1')"`,
    `n="$(cd "$${HOME_VAR}/sessions" && sqlite3 registry.db "select 1; select 2")"`,
    `cd ${MOUNT}/sessions; echo "it's $(sqlite3 registry.db .tables)"`,
    `cd ${MOUNT} || cd /tmp; cd sessions && sqlite3 registry.db`,
    `cd ${MOUNT}/sessions && sqlite3 "$PWD/registry.db"`,
    `cd ${MOUNT} && cd "\${PWD}/sessions" && sqlite3 registry.db`,
  ])("refuses a relative open after a cd: %s", (command) => {
    const decision = evaluateCommandPolicy(command, REMOTE);
    expect(decision.action).toBe("block");
    expect(decision.reason).toContain("Querying the registry from a remote host");
  });

  it.each([
    `ls $${HOME_VAR}/knowledge/*`,
    `ls ${MOUNT}/knowledge/*`,
    `cat ${MOUNT}/knowledge/*/*.md`,
    `ls ${MOUNT}/*`,
    `ls ${MOUNT}/sessions/*.json`,
    `ls ${MOUNT}/sessions/{a,b}.json`,
    `ls ~/${REMOTE_STAGE_DIR_NAME}/sessions/*`,
    "sqlite3 /tmp/sessions/*",
    "sqlite3 *.db",
    `cd ${MOUNT}/knowledge && grep -rn "registry.db" .`,
    `cd ${MOUNT}/knowledge && grep -rn "registry.db\\|sqlite" .`,
    `cd ${MOUNT}/knowledge && rg "sqlite.*\\.db" .`,
    `cd ${MOUNT} && grep -rn "sessions/registry.db" docs knowledge`,
    `cd ${MOUNT} && bin/mem log "sqlite registry.db opened remotely"`,
    `pushd ${MOUNT}/knowledge && ls && popd && sqlite3 dev.db`,
    `ssh gateway "sqlite3 -readonly ~/instance/sessions/registry.db \\"select $(date +%s)\\""`,
    `cd ${MOUNT}/knowledge && cat *`,
    `cd ${MOUNT} && ls * && cat docs/*.md`,
    // Back out of the mount: a relative name means the new directory.
    `cd ${MOUNT}/knowledge && ls; cd /srv/agents/main/app && sqlite3 dev.db`,
    `(cd ${MOUNT}/sessions && ls); sqlite3 registry.db`,
    "cd /srv/agents/main/app && sqlite3 registry.db",
    `cd ${MOUNT}/sessions && ssh gateway sqlite3 registry.db .tables`,
  ])("allows %s, which reaches no live database", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `bash -c 'cd '\\''${MOUNT}/sessions'\\'' && sqlite3 registry.db'`,
    `bash -c "cd \\"${MOUNT}/sessions\\" && sqlite3 registry.db"`,
    `find . -exec bash -c 'cd ${MOUNT}/sessions && sqlite3 registry.db' \\;`,
    `eval 'cd ${MOUNT}/sessions && sqlite3 registry.db'`,
    `bash -c 'eval $'\\''cd ${MOUNT}/sessions && sqlite3 registry.db'\\'''`,
  ])("refuses a relative open in a script with quoting of its own: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `bash -c $'cd ${MOUNT} && ssh gateway \\'sqlite3 sessions/registry.db\\''`,
    `bash -c $'cd ${MOUNT} && ls; ssh -o BatchMode=yes gateway "sqlite3 sessions/registry.db \\'select 1\\'"'`,
  ])("allows an ssh query written inside a local script: %s", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  const OPEN = `cd ${MOUNT}/sessions && sqlite3 registry.db`;

  it.each([
    `bash -c -e '${OPEN}'`,
    `bash -ce '${OPEN}'`,
    `bash -c -o pipefail "${OPEN}"`,
    `sh -c -- '${OPEN}'`,
    `bash -C -c '${OPEN}'`,
    `su -c '${OPEN}'`,
    `su app -c "${OPEN}"`,
    `su - app -lc '${OPEN}'`,
    `su -s /bin/sh app --command='${OPEN}'`,
    `sudo su -c '${OPEN}'`,
    `su -c 'cd ${MOUNT}/sessions && sqlite3 other.db'`,
    `cd ${MOUNT} && su -c 'sqlite3 sessions/other.db'`,
    `su -c 'bash -c -e "${OPEN}"'`,
  ])("refuses a relative open in the script of %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `bash -c -e "cd ${MOUNT} && ssh gateway 'sqlite3 sessions/registry.db'"`,
    `su -c "cd ${MOUNT} && ssh gateway 'sqlite3 sessions/registry.db'"`,
    `su app -c "ssh gateway 'cd ${GATEWAY_HOME}/sessions && sqlite3 registry.db'"`,
    `cd ${MOUNT}/knowledge && su -c 'cat x.md'`,
    // The query's own quotes, inside the script's.
    `bash -ce 'cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\'''`,
    `bash -c -e 'cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\'''`,
    `sh -c -- 'cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\'''`,
    `su -c 'cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\'''`,
    // Inside another script, whose quoting one reading leaves in place.
    `bash -c 'su -c "cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\''"'`,
    `bash -c 'bash -c -e "cd ${MOUNT} && ssh gateway '\\''sqlite3 sessions/registry.db'\\''"'`,
  ])("allows %s, which opens nothing on this host", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it("judges a long run of globs or directory changes without stalling", () => {
    const startedAt = Date.now();
    expect(actionOf(`ls ${MOUNT}/sessions/${"*a".repeat(5_000)}x`)).toBe("allow");
    expect(actionOf(`ls ${MOUNT}/sessions/${"{*,?*}".repeat(2_000)}x`)).toBe("allow");
    expect(actionOf(`ls ${MOUNT}/sessions/${"{".repeat(5_000)}`)).toBe("allow");
    expect(actionOf(`cd ${MOUNT}/knowledge${" || cd a".repeat(500)}; cat x.md`)).toBe("allow");
    expect(actionOf(`echo ${'"$('.repeat(5_000)}`)).toBe("allow");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("judges a long heredoc after a cd without stalling", () => {
    const bullets = Array.from({ length: 1_000 }, (_, i) => `* item ${i}: see [notes](docs/n${i}.md), **bold** and x.db`).join("\n");
    const startedAt = Date.now();
    expect(actionOf(`cd ${MOUNT}/knowledge; cat > x.md <<'EOF'\n${bullets}\nEOF`)).toBe("allow");
    expect(actionOf(`cd ${MOUNT}/knowledge; cat > x.md <<'EOF'\n${"* ".repeat(25_000)}\nEOF`)).toBe("allow");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  const QUERY = `sqlite3 ${GATEWAY_HOME}/sessions/registry.db .tables`;

  // Read as text, the line is cut at a separator inside the ssh's quotes.
  it.each([
    `hundredfold grant run -- ssh gateway "${QUERY}; date"`,
    `hundredfold grant run -- ssh gateway '${QUERY} && date'`,
    `hundredfold grant run -- ssh gateway "${QUERY} | head"`,
    `hundredfold grant run -- ssh gateway "${QUERY}\ndate"`,
    `rows=$(hundredfold grant run -- ssh gateway "${QUERY}; date")`,
    `hundredfold grant run --cpus 2 --time 5m -- ssh gateway "${QUERY}; date" 2>&1 | head`,
    `cd "/srv/my work" && hundredfold grant run -- ssh gateway '${QUERY}; echo $?' </dev/null`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; hundredfold grant run -- ssh gateway '${QUERY}; id'`,
    `hundredfold grant run -- ssh -t -p 2222 -l deploy -o BatchMode=yes gateway "${QUERY}; date"`,
    `hundredfold grant run -- ssh gateway bash -lc "${QUERY}; date"`,
    `hundredfold grant run -- ssh deploy@gateway "${QUERY}; date" 2>&1 | tail -n 5; echo x""ssh`,
  ])("allows a granted ssh whose script holds a second command: %s", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; sqlite3 ${DB}`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date" >${DB}`,
    `hundredfold grant run -- ssh gateway >${DB} "true; date"`,
    `hundredfold grant run -- ssh gateway "$(sqlite3 ${DB}); date"`,
    // Backticks in the ssh's double quotes run on this host, and nothing else reads them.
    `hundredfold grant run -- ssh gateway "${QUERY} \`sqlite3 ${DB}\`; date"`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date \`true <${DB}\`"`,
    // ssh runs these, or opens the file, on this host.
    `hundredfold grant run -- ssh -o ProxyCommand="sqlite3 ${DB} .tables; true" gateway true`,
    `hundredfold grant run -- ssh -oProxyCommand='sqlite3 ${DB} .tables; true' gateway true`,
    `hundredfold grant run -- ssh -o 'ProxyCommand sqlite3 ${DB} .dump | nc h 1' gateway true`,
    `hundredfold grant run -- ssh -o KnownHostsCommand="sqlite3 ${DB} .tables; true" gateway true`,
    `hundredfold grant run -- ssh -o PermitLocalCommand=yes -o LocalCommand="sqlite3 ${DB} .dump; true" gateway true`,
    `hundredfold grant run -- ssh -E "${DB}" gateway "true; date"`,
    `hundredfold grant run -- ssh gateway -E "${DB}" "true; date"`,
    `hundredfold grant run -- ssh -F "${DB}" gateway "true; date"`,
    `hundredfold grant run -- ssh -i "${DB}" gateway "true; date"`,
    `hundredfold grant run -- ssh gateway "-E" "${DB}" "true; date"`,
    `hundredfold grant run -- ssh gateway '-oProxyCommand=sqlite3 ${DB} .dump' "true; date"`,
    // A bash 5.3 \${ command; } substitution in the ssh's double quotes runs on this host.
    `hundredfold grant run -- ssh gateway "${QUERY}; date \${ sqlite3 ${DB}; }"`,
    // The data line's quote swallows the local line after the heredoc.
    `<<'EOF'\nhundredfold grant run ssh '${DB}\nEOF\nsqlite3 ${DB}\n'`,
    `cat <<'EOF'\nhundredfold grant run -- ssh gateway "${DB}\nEOF\nsqlite3 ${DB}\n"`,
    // An unquoted heredoc expands its data, quotes or not.
    `<<EOF\nhundredfold grant run -- ssh gateway '${QUERY}; $(sqlite3 ${DB})'\nEOF`,
    `cat <<-X\nhundredfold grant run -- ssh gateway '${QUERY} | \`sqlite3 ${DB}\`'\nX`,
    // The quote never closes, so it may have swallowed local lines.
    `hundredfold grant run -- ssh gateway "${QUERY}; date`,
    // Only an ssh is read whole: these all run on this host.
    `hundredfold grant run -- sqlite3 ${DB} "select 1; select 2"`,
    `echo "$(hundredfold grant run -- sqlite3 ${DB} "select 1; select 2")"`,
    `bash -c "hundredfold grant run -- sqlite3 ${DB}; date"`,
    `bash <<'EOF'\nhundredfold grant run -- sqlite3 ${DB}\nEOF`,
    // A later line's half is its own, though an earlier command has the same one.
    `hundredfold grant run -- ssh gateway '${QUERY}; date'\n<<EOF\nhundredfold grant run -- ssh gateway '${QUERY}; $(sqlite3 ${DB})'\nEOF`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"\n<<'EOF'\nhundredfold grant run -- ssh gateway "${QUERY}\nEOF\nsqlite3 ${DB}\n"`,
    // The same line twice, the second time as data whose quote swallows a local line.
    `hundredfold grant run -- ssh gateway "${DB}; date\n"\n<<'EOF'\nhundredfold grant run -- ssh gateway "${DB}; date\nEOF\nsqlite3 ${DB}\n"`,
    // A quote in heredoc data turns those after it round: the ssh is inside the echo's string, the query outside it.
    `cat <<EOF\ndon't\nEOF\necho 'x\nhundredfold grant run -- ssh gateway "${DB}' ; sqlite3 ${DB}; 'b"\n'`,
    `cat <<EOF\na"b\nEOF\necho "x\nhundredfold grant run -- ssh gateway "${DB}; sqlite3 ${DB}; date"\n"`,
    // The shell joins a continued line without a space: this is \`-4o ProxyCommand=…\`.
    `hundredfold grant run -- ssh -4\\\no "ProxyCommand=sqlite3 ${DB}; true" gateway`,
    // Nor is a no-break space one that ends a word.
    `hundredfold grant run -- ssh gateway\u00a0x -o "ProxyCommand=sqlite3 ${DB}; true"`,
    // Another ssh in the line runs its backticks on this host, and a variable can name the database.
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; ssh gateway "date \`sqlite3 ${DB}\`"`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; d=${DB.slice(0, -3)}; sqlite3 $d.db`,
    // So does one with an option that runs a program or opens a file here, wherever it stands.
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; ssh gateway -o"ProxyCommand=sqlite3 ${DB}" true`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; hundredfold grant run -- ssh -E ${DB} gateway true`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; s"sh" -E ${DB} gateway true`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; bash -c 'ssh -E ${DB} gateway true'`,
    `hundredfold grant run -- ssh gateway "${QUERY}; date"; ssh gateway 2>err -E ${DB} true`,
    // An `ssh` that is only part of a word vouches for no other.
    `hundredfold grant run -- ssh -o ProxyCommand="sqlite3 ${DB} .tables; true" gateway true; echo x""ssh gateway true`,
    `hundredfold grant run -- ssh -E "${DB}" gateway "true; date" && echo 'via-'"ssh gateway done"`,
    `hundredfold grant run -- ssh -E "${DB}" gateway "true; date"; git commit -m "auto"'ssh gateway fix'`,
    `hundredfold grant run -- ssh -E "${DB}" gateway "true; date"; echo 'a\\ssh gateway true'`,
    `hundredfold grant run -- ssh -E "${DB}" gateway x""ssh gateway "true; date"`,
    // The word after the host may expand to nothing, or to an option, and ssh then reads on.
    `shopt -s nullglob; hundredfold grant run -- ssh gateway zz* -E ${DB} "a; b"`,
    `shopt -s nullglob; hundredfold grant run -- ssh gateway "zz"* -E ${DB} "a; b"`,
    `shopt -s nullglob; hundredfold grant run -- ssh gateway ./zz* -E ${DB} "a; b"`,
    `HOME=-E; hundredfold grant run -- ssh gateway ~ ${DB} "true; date"`,
  ])("still refuses a local open beside a grant: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  // Harmless, but past a heredoc or a continued line no quote is sure to be one.
  it.each([
    `bash <<'EOF'\nhundredfold grant run -- ssh gateway "${QUERY}; date"\nEOF`,
    `hundredfold grant run -- ssh gateway \\\n  "${QUERY}; date"`,
  ])("keeps refusing a granted ssh it cannot surely read whole: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `ssh gateway "\`sqlite3 ${DB}\`"`,
    `ssh gateway "uptime; \`sqlite3 ${DB}\`"`,
    `ssh gateway "\`cd ${MOUNT}/sessions && sqlite3 registry.db\`"`,
    `ssh gateway "\`echo \\\`sqlite3 ${DB}\\\`\`"`,
    `ssh gateway "$(echo "\`sqlite3 ${DB}\`")"`,
    `ssh gateway "\${ sqlite3 ${DB}; }"`,
    // A stray backtick hides no substitution after it.
    `ssh gateway "it\`s; $(sqlite3 ${DB})"`,
    `d=${DB.slice(0, -3)}; echo \`echo \\\`sqlite3 \\$d.db\\\`\``,
  ])("refuses a substitution that runs here inside an ssh's double quotes: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `ssh -o ProxyCommand="sqlite3 ${DB} .tables" gateway true`,
    `ssh -oProxyCommand='sqlite3 ${DB} .tables' gateway true`,
    `ssh -4o 'proxycommand sqlite3 ${DB} .tables' gateway true`,
    `ssh -o PermitLocalCommand=yes -o LocalCommand="sqlite3 ${DB}" gateway true`,
    `ssh -o KnownHostsCommand="sqlite3 ${DB}" gateway true`,
    `ssh -o ProxyCommand='cd ${MOUNT}/sessions; sqlite3 registry.db' gateway true`,
    `ssh -E ${DB} gateway true`,
    `ssh $HOST -E ${DB} gateway true`,
    `ssh -vE${DB} gateway true`,
    `ssh "-E" "${DB}" gateway true`,
    `ssh gateway -E ${DB} true`,
    `ssh gateway &>f -E ${DB} true`,
    `ssh -F ${DB} gateway true`,
    `cd ${MOUNT}/sessions; ssh -E registry.db gateway true`,
    `hundredfold grant run -- ssh gateway &>f -E ${DB} "a; b"`,
    // The shell may expand a bare word to nothing, or a brace group to an option.
    `ssh gateway zz* -E ${DB} true`,
    `ssh gateway {-E,${DB}} true`,
  ])("refuses an ssh option that opens the database here: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `<<'EOF'\nssh gateway 'x\nEOF\nsqlite3 ${DB}\n'`,
    `cat <<-"A B"\n\tssh gateway 'x\n\tA B\nsqlite3 ${DB}\n'`,
    `cat <<A <<'B'\nx\nA\nssh gateway 'x\nB\nsqlite3 ${DB}\n'`,
    `cat <<EOF\nssh gateway '$(sqlite3 ${DB})'\nEOF`,
    `cat <<EOF\nssh gateway '\`sqlite3 ${DB}\`'\nEOF`,
    `cat <<'EOF'\nit's\nEOF\ncd ${MOUNT}/sessions; sqlite3 registry.db; echo 'x'`,
    // Nor does a quote inside another string's substitution open one.
    `x="$(ssh gateway "it's up")"; cd ${MOUNT}/sessions; sqlite3 registry.db; echo 'done'`,
  ])("refuses an open behind a quote that opens no string: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `bash -c 'd=${MOUNT}/sessions/registry; sqlite3 $d.db'`,
    `d=${MOUNT}/sessions/registry; sqlite3 $d.db`,
    `d=${MOUNT}/sessions/registry bash -c 'sqlite3 $d.db'`,
    `export M=${MOUNT}; sqlite3 "$M/sessions/registry.db"`,
    `M=${MOUNT}; S=$M/sessions; sqlite3 "\${S}/registry.db"`,
    `M=${MOUNT}; cd $M/sessions && sqlite3 registry.db`,
    `M=${MOUNT}; ssh gateway true >$M/sessions/registry.db`,
    `[ -d ${MOUNT} ] && M=${MOUNT} || M=/tmp; sqlite3 $M/sessions/registry.db`,
    `sqlite3 {-readonly,${DB}}`,
  ])("refuses a database named through a variable or a brace group: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `find ${MOUNT} -name 'registry*' -exec sqlite3 {} .dump +`,
    `find ${MOUNT} -name '*.db' -exec cp {} /tmp \\;`,
    `find ${MOUNT} -iname 'REGISTRY.DB' -exec sh -c 'sqlite3 "$1"' _ {} \\;`,
    `find ${MOUNT} -path '*/sessions/*' -type f -exec sqlite3 {} ';'`,
    `find ${MOUNT} \\( -name '*.md' -o -name '*.db' \\) -exec cp {} /tmp \\;`,
    `find ${MOUNT} -type f -exec md5sum {} +`,
    `find ${MOUNT} -name 'registry*' -delete`,
    `find ${MOUNT} -delete`,
    `find ${MOUNT}/sessions -type f -delete`,
    `find ${MOUNT}/sessions/ -mtime +30 -delete`,
    `cd ${MOUNT}/sessions && find . -type f -delete`,
    `M=${MOUNT}; find $M/sessions -type f -delete`,
    `find ${MOUNT} -name .git -prune -o -type f -exec sqlite3 {} \\;`,
    `cd ${MOUNT} && find . -name registry.db -exec sqlite3 {} .tables \\;`,
    `M=${MOUNT}; find $M/sessions -name 'reg*' -execdir sqlite3 {} \\;`,
  ])("refuses a find that opens or removes the registry it selects: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `find ${MOUNT} -name 'registry*'`,
    `find ${MOUNT} -name '*.md' -exec cat {} +`,
    `find ${MOUNT} -type f -exec grep -l x {} +`,
    `find ${MOUNT} -type d -exec chmod 755 {} \\;`,
    `find ${MOUNT} -maxdepth 1 -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -path ${MOUNT}/sessions -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} \\( -name .git -o -name sessions \\) -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT}/knowledge -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT}/knowledge -type f -delete`,
    `find ~ -name '*.db' -exec sqlite3 {} .tables \\;`,
    `find . -name '*.db' -exec sqlite3 {} .tables \\;`,
    `M=${MOUNT}; cat $M/docs/a.md; echo '$M/sessions/registry.db'`,
    `M=${MOUNT}; M=/tmp; sqlite3 $M/sessions/registry.db`,
    `echo $((1<<2)); cat <<'EOF' > n.md\nit's \`ssh gateway "x"\`\nEOF`,
  ])("allows %s, which opens no live database", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `hundredfold grant run --shell 'ssh gateway ${QUERY}'`,
    `hundredfold grant run --cpus 2 --shell="ssh gateway ${QUERY}"`,
    `echo "$(ssh gateway "${QUERY}")"`,
    `rows="$(ssh gateway "${QUERY}; date")"; echo "$rows"`,
    `echo "\`ssh gateway '${QUERY}'\`"`,
    `H=${GATEWAY_HOME}; echo "$(ssh gateway "sqlite3 $H/sessions/registry.db .tables")"`,
    `ssh $HOST sqlite3 -readonly ${GATEWAY_HOME}/sessions/registry.db .tables`,
    // Were $HOST empty, `-l` and `-c` would be the ssh's own options.
    `ssh $HOST ls -l ${GATEWAY_HOME}/sessions/registry.db`,
    `HOST=gateway; ssh -t $USER@$HOST -- wc -c ${GATEWAY_HOME}/sessions/registry.db`,
    `hundredfold grant run -- ssh $HOST ls -l ${GATEWAY_HOME}/sessions/registry.db`,
    `ssh -i /keys/k -J jump -o ProxyCommand="ssh -W %h:%p jump" gateway "${QUERY}"`,
    `ssh gateway -- sqlite3 -readonly ${GATEWAY_HOME}/sessions/registry.db .tables`,
  ])("allows the gateway's own query however the ssh is wrapped: %s", (command) => {
    expect(evaluateCommandPolicy(command, REMOTE)).toEqual({ action: "allow" });
  });

  it.each([
    `hundredfold grant run --shell 'ssh gateway sqlite3 ${DB}'`,
    `hundredfold grant run --shell '${QUERY}'`,
    `hundredfold grant run --shell 'ssh gateway true' >${DB}`,
    `echo "$(${QUERY})"`,
    `echo "$(ssh gateway "true")" ${GATEWAY_HOME}/sessions/registry.db`,
    // The path an ssh prints is opened here.
    `sqlite3 "$(ssh gateway 'echo ${DB}')"`,
    `sqlite3 "\`ssh gateway "uptime" && ssh gateway echo ${DB}\`"`,
  ])("still refuses a local open around such a wrapped ssh: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it("judges thousands of nested or unclosed quotes, heredocs and variables without stalling", () => {
    const startedAt = Date.now();
    expect(actionOf(`echo ${'"`'.repeat(1_500)}`)).toBe("allow");
    expect(actionOf(`echo ${'"`$("${ '.repeat(500)}`)).toBe("allow");
    expect(actionOf(`${"cat <<A\n".repeat(1_000)}${"A\n".repeat(1_000)}`)).toBe("allow");
    expect(actionOf(`a=x\n${"a=$a$a\n".repeat(60)}ls ${"$a.db ".repeat(1_000)}`)).toBe("allow");
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  // The quote in the first substitution garbles the first split, and the second must still read the `sh -c` script.
  it.each([
    `("$("'")")&(sh -c '"\`ssh w -o'\\''ProxyCommand=find ${MOUNT} -exec cp {} \\\\;'\\''\`"')`,
    `echo "$(echo "'")"; sh -c '"\`ssh w -o'\\''ProxyCommand=find ${MOUNT} -exec cp {} \\\\;'\\''\`"'`,
  ])("keeps a backtick span that is not in double quotes while blanking the others: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  // `-prune` is true: an action joined to it still runs. It leaves a directory out only where it is surely reached.
  it.each([
    `find ${MOUNT} -name 'registry*' -prune -exec sqlite3 {} \\;`,
    `find ${MOUNT}/sessions -name 'registry.db*' -prune -exec cp {} /tmp \\;`,
    `find ${MOUNT} -name sessions -path '*/old/*' -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -type d -name sessions -empty -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -depth -name sessions -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -mindepth 2 -name sessions -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} \\( -name .git -o -name node_modules \\) -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} ! \\( -name '*.md' -o -name .git \\) -type f -exec cp {} /tmp \\;`,
  ])("refuses a find whose expression can reach the registry: %s", (command) => {
    expect(actionOf(command)).toBe("block");
  });

  it.each([
    `find ${MOUNT} -name node_modules -prune -exec rm -rf {} +`,
    `find ${MOUNT} -name .git -prune -exec cp {} /tmp \\;`,
    `find ${MOUNT} \\( -name sessions -o -name .git \\) -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -name '*.db' -a -name '*.md' -exec sqlite3 {} \\;`,
    `find ${MOUNT} -name registry.db -false -exec sqlite3 {} \\;`,
    `find ${MOUNT}/sessions -mindepth 2 -exec sqlite3 {} \\;`,
    `find ${MOUNT} -mindepth 1 -name sessions -prune -o -type f -exec cp {} /tmp \\;`,
    `find ${MOUNT} -name '*.db' -exec cp {} /tmp \\; -o -name sessions -prune`,
  ])("allows a find whose expression cannot reach the registry: %s", (command) => {
    expect(actionOf(command)).toBe("allow");
  });

  it("still refuses a mount path in a command beside an ssh one", () => {
    expect(actionOf(`ssh gateway true && sqlite3 ${DB}`)).toBe("block");
  });

  it("judges a run of escapes before an unclosed quote without stalling", () => {
    const startedAt = Date.now();
    expect(actionOf(`echo ${"\\a".repeat(26)} "unclosed`)).toBe("allow");
    // A backtracking quote check takes seconds here and doubles with each escape.
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("refuses a Write or Edit of a live database file", () => {
    expect(evaluateWritePathPolicy(DB, REMOTE).action).toBe("block");
    expect(evaluateWritePathPolicy(`${DB}-wal`, REMOTE).action).toBe("block");
    expect(evaluateWritePathPolicy(STAGE, REMOTE).action).toBe("block");
    expect(evaluateWritePathPolicy("/tmp/x.db", REMOTE).action).toBe("allow");
    expect(evaluateWritePathPolicy(`${MOUNT}/knowledge/x.md`, REMOTE).action).toBe("allow");
  });

  it("leaves a local session alone", () => {
    expect(evaluateCommandPolicy(`sqlite3 ${DB}`).action).toBe("allow");
    expect(evaluateCommandPolicy(`sqlite3 $${HOME_VAR}/sessions/registry.db`).action).toBe("allow");
    expect(evaluateCommandPolicy(`cd ${MOUNT}/sessions && sqlite3 registry.d?`).action).toBe("allow");
    expect(evaluateWritePathPolicy(DB).action).toBe("allow");
  });
});
