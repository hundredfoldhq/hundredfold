import { describe, expect, it } from "vitest";
import { redactJson, redactText } from "../redact.js";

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

  it("leaves other uses of the word alone", () => {
    const plain = JSON.stringify({ blockKind: "capability", capabilities: ["chat"], capability: "image" });
    expect(redactText(plain)).toBe(plain);
    expect(redactJson({ capability: "image" })).toEqual({ capability: "image" });
  });
});
