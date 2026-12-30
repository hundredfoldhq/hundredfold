import { describe, expect, it } from "vitest";
import { redactJson, redactLargeText, redactText, redactToolInput } from "../redact.js";

/* The session capability is a credential a shell can print, so it is hidden wherever the gateway token would be. */

const NAMES = ["HUNDREDFOLD_GATEWAY_TOKEN", "HUNDREDFOLD_SESSION_CAPABILITY"] as const;
/** Neutral values in the capability's alphabet, a leading dash and underscore among them. */
const VALUES = ["q7Zc2Vd9Lm4Xs8Rt1Bn6Hj3Kp5Fw0Ga2Ye7Ui4Oo9As1", "-k3-Qm_8vT2xN5bR7cD9fG1hJ4lP6sW0yZaEiOuMnBvC", "_9aB-cD_eF-gH_iJ-kL_mN-oP_qR-sT_uV-wX_yZ-01234"];

type Form = (name: string, value: string) => string;

const ENVIRONMENT_FORMS: Record<string, Form> = {
  "env": (n, v) => `HOME=/tmp/x\n${n}=${v}\nSHELL=/bin/sh`,
  "export, single quotes": (n, v) => `export ${n}='${v}'`,
  "export, double quotes": (n, v) => `export ${n}="${v}"`,
  "declare -x": (n, v) => `declare -x ${n}="${v}"`,
  "a named line": (n, v) => `${n}: ${v}`,
  "grep output": (n, v) => `tmp/env.txt:12:${n}=${v}`,
  "JSON": (n, v) => JSON.stringify({ [n]: v }),
  "JSON in JSON": (n, v) => JSON.stringify({ output: JSON.stringify({ [n]: v }) }),
  "env inside a JSON string": (n, v) => JSON.stringify({ stdout: `A=1\n${n}=${v}\nB=2\n` }),
  "a Python dict": (n, v) => `environ({'${n}': '${v}', 'TERM': 'xterm'})`,
  "inside sh -c": (n, v) => `sh -c '${n}=${v} ./run.sh'`,
};

const HEADER_FORMS: Record<string, (header: string) => string> = {
  "a header line": (h) => h,
  "curl -H, double quotes": (h) => `curl -s -H "${h}" http://127.0.0.1:7799/api/memory/scope`,
  "curl -H, single quotes": (h) => `curl -s -H '${h}' http://127.0.0.1:7799/api/memory/scope`,
  "curl --header, continued": (h) => `curl -s \\\n  --header "${h}" \\\n  http://127.0.0.1:7799/x`,
  "curl -v output": (h) => `> GET /x HTTP/1.1\n> ${h}\n> accept: */*`,
  "inside a JSON string": (h) => JSON.stringify({ command: `curl -H "${h}" http://127.0.0.1:7799/x` }),
};

describe("transcript redaction of the session capability", () => {
  for (const [label, form] of Object.entries(ENVIRONMENT_FORMS)) {
    it(`hides it in ${label}, as the gateway token`, () => {
      for (const name of NAMES) {
        for (const value of VALUES) expect(redactText(form(name, value)), `${name} ${value}`).not.toContain(value.slice(1, -1));
      }
    });
  }

  for (const [label, form] of Object.entries(HEADER_FORMS)) {
    it(`hides its header in ${label}, as the bearer token's`, () => {
      for (const value of VALUES) {
        expect(redactText(form(`Authorization: Bearer ${value}`)), `bearer ${value}`).not.toContain(value.slice(1, -1));
        expect(redactText(form(`x-hundredfold-session-capability: ${value}`)), `capability ${value}`).not.toContain(value.slice(1, -1));
      }
    });
  }

  it("hides it in a structured value, by the key that names it", () => {
    const hidden = redactJson({ env: { HUNDREDFOLD_SESSION_CAPABILITY: VALUES[0] }, headers: { "x-hundredfold-session-capability": VALUES[1] }, sessionCapability: VALUES[2] });
    for (const value of VALUES) expect(JSON.stringify(hidden)).not.toContain(value);
  });

  /* The call that the memory notice teaches, which carries the gateway's token and the capability. */
  const HEADER = "x-hundredfold-session-capability";
  const CALLS: Record<string, (token: string, capability: string) => string> = {
    "double quotes": (t, c) => `curl -s -H "Authorization: Bearer ${t}" -H "${HEADER}: ${c}" -d '{"query":"x"}' http://127.0.0.1:7799/api/memory/recall`,
    "single quotes": (t, c) => `curl -s -H 'Authorization: Bearer ${t}' -H '${HEADER}: ${c}' http://127.0.0.1:7799/api/memory/recall`,
    "the header in no quotes": (t, c) => `curl -s -H "Authorization: Bearer ${t}" -H ${HEADER}:${c} http://127.0.0.1:7799/api/memory/recall`,
    "--oauth2-bearer before the header": (t, c) => `curl -s --oauth2-bearer ${t} -H ${HEADER}:${c} http://127.0.0.1:7799/api/memory/recall`,
    "--oauth2-bearer after it, in quotes": (t, c) => `curl -s -H "${HEADER}: ${c}" --oauth2-bearer "${t}" http://127.0.0.1:7799/api/memory/recall`,
    "--oauth2-bearer, continued": (t, c) => `curl -s \\\n  --oauth2-bearer '${t}' \\\n  -H '${HEADER}: ${c}' \\\n  http://127.0.0.1:7799/x`,
    "a proxy password beside them": (t, c) => `curl -U "me:${t}" -H "${HEADER}: ${c}" http://127.0.0.1:7799/x`,
  };

  for (const [label, form] of Object.entries(CALLS)) {
    it(`hides both credentials of one curl call: ${label}`, () => {
      for (const [i, capability] of VALUES.entries()) {
        const token = VALUES[(i + 1) % VALUES.length];
        const command = form(token, capability);
        const shown = [redactText(command), redactLargeText(command), redactText(JSON.stringify({ command })), redactText(JSON.stringify(redactToolInput({ command })))];
        for (const text of shown) {
          expect(text, text).not.toContain(token.slice(1, -1));
          expect(text, text).not.toContain(capability.slice(1, -1));
        }
      }
    });
  }

  it("hides it as an option's value in a tool call's list of arguments", () => {
    for (const value of VALUES) {
      const input = { command: "tool", args: ["--session-capability", `q${value}`, `--session-capability=${value}`, "--verbose"] };
      expect(redactToolInput(input)).toEqual({ command: "tool", args: ["--session-capability", "[REDACTED]", "--session-capability=[REDACTED]", "--verbose"] });
    }
  });

  it.each<[string, (header: string, value: string) => string]>([
    ["escaped spaces", (h, v) => `curl -H ${h}:\\ ${v} http://127.0.0.1:7799/x`],
    ["an escaped space before the colon", (h, v) => `curl --header ${h}\\ :\\ ${v} http://127.0.0.1:7799/x`],
    ["glued to -H, in quotes", (h, v) => `curl -s "-H${h}: ${v}" http://127.0.0.1:7799/x`],
    ["glued to -H, escaped", (h, v) => `curl -sH${h}:\\ ${v} http://127.0.0.1:7799/x`],
    ["glued to -H, in a list", (h, v) => JSON.stringify({ args: ["curl", `-H${h}: ${v}`, "http://127.0.0.1:7799/x"] })],
  ])("hides its header as an API key's: %s", (_name, form) => {
    for (const header of ["x-api-key", HEADER]) {
      for (const value of VALUES) {
        const text = form(header, value);
        for (const shown of [redactText(text), redactLargeText(text), redactText(JSON.stringify({ command: text }))]) {
          expect(shown, shown).not.toContain(value.slice(1, -1));
          expect(shown).toContain("http://127.0.0.1:7799/x");
        }
      }
    }
  });

  /* In a JSON string the bearer rule reads over a written line break, and takes what is glued before the next name with it. */
  const LINES: Record<string, (line: string, n: number) => string> = {
    "added in a diff": (line) => `+${line}`,
    "removed in a diff": (line) => `-${line}`,
    "found by grep -n": (line, n) => `${n}:${line}`,
    "found by grep -r": (line) => `conf/headers.txt:${line}`,
    "found by grep -rn": (line, n) => `conf/headers.txt:${n}:${line}`,
    "--header= in an arguments file": (line) => `--header=${line}`,
    "-H in an arguments file": (line) => `-H${line}`,
    "header= in a curl config": (line) => `header="${line}"`,
    "with nothing before them": (line) => line,
  };

  describe.each(["Bearer", "Basic"])("after an Authorization: %s line in a JSON string", (scheme) => {
    it.each(Object.entries(LINES))("hides it in lines %s", (_label, line) => {
      const headers = [HEADER, "x-hundredfold-hook-secret", "x-hundredfold-bootstrap-grant"];
      for (const [header, i] of headers.flatMap((name) => VALUES.map((_value, at) => [name, at] as const))) {
        const [value, token] = [VALUES[i], VALUES[(i + 1) % VALUES.length]];
        const printed = `${line(`Authorization: ${scheme} ${token}`, 1)}\n${line(`${header}: ${value}`, 2)}\n${line("accept: text/plain", 3)}\n`;
        const json = JSON.stringify({ stdout: printed });
        const shown = [printed, json, JSON.stringify({ output: json })].flatMap((text) => [redactText(text), redactLargeText(text)]);
        for (const text of shown) {
          expect(text, text).not.toContain(token.slice(1, -1));
          expect(text, text).not.toContain(value.slice(1, -1));
          expect(text, text).toContain("text/plain");
        }
      }
    });
  });

  it("hides it on a line continued with no space before the backslash, in a JSON string", () => {
    for (const [i, value] of VALUES.entries()) {
      const token = VALUES[(i + 1) % VALUES.length];
      const json = JSON.stringify({ command: `curl -H Authorization:\\ Bearer\\ ${token}\\\n-H${HEADER}:\\ ${value} http://127.0.0.1:7799/x` });
      for (const shown of [redactText(json), redactLargeText(json)]) {
        expect(shown, shown).not.toContain(token.slice(1, -1));
        expect(shown, shown).not.toContain(value.slice(1, -1));
      }
    }
  });

  /* The value takes the written line break after it, and the next line's name with it: that line is read again alone. */
  const ASSIGNED: Record<string, (value: string) => string> = {
    "as the shell has it": (v) => `HUNDREDFOLD_SESSION_CAPABILITY=${v}`,
    "with spaces": (v) => `SESSION_CAPABILITY = ${v}`,
    "in camel case": (v) => `sessionCapability=${v}`,
  };

  for (const [label, assigned] of Object.entries(ASSIGNED)) {
    it(`hides it and the cookie on the next line of a JSON string: ${label}`, () => {
      const cookie = "c00kie-Zk4Tq8Wn2Lp6";
      for (const header of [`Cookie: sid=${cookie}`, `Set-Cookie: sid=${cookie}; Path=/`]) {
        for (const lineBreak of ["\n", "\r\n"]) {
          const text = JSON.stringify({ out: `${assigned(VALUES[0])}${lineBreak}${header}` });
          for (const shown of [text, JSON.stringify({ stdout: text })]) {
            for (const hidden of [redactText(shown), redactLargeText(shown)]) {
              expect(hidden, shown).not.toContain(cookie);
              expect(hidden, shown).not.toContain(VALUES[0]);
            }
          }
        }
      }
    });
  }

  it("leaves other uses of the word alone", () => {
    const plain = JSON.stringify({ blockKind: "capability", capabilities: ["chat"], capability: "image" });
    expect(redactText(plain)).toBe(plain);
    expect(redactJson({ capability: "image" })).toEqual({ capability: "image" });
  });
});
