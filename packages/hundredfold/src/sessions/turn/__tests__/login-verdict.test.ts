import { describe, expect, it } from "vitest";
import { isUnreachableError, provesLogin } from "../login-verdict.js";

describe("what shows that a provider accepted a login", () => {
  it("is work it asked for, or Claude's own context figure; never text, which is how a CLI prints a refusal", () => {
    for (const engine of ["claude", "codex", "opencode"]) {
      expect(provesLogin(engine, { type: "tool_use" })).toBe(true);
      expect(provesLogin(engine, { type: "text" })).toBe(false);
      expect(provesLogin(engine, { type: "status" })).toBe(false);
    }
    expect(provesLogin("claude", { type: "context" })).toBe(true);
    expect(provesLogin("codex", { type: "context" })).toBe(false);
  });
});

describe("an error every session on the login would meet", () => {
  it("is a network or provider fault, not one of the session's own", () => {
    for (const error of ["API Error: Connection error.", "getaddrinfo EAI_AGAIN api.example.com", "fetch failed", "HTTP 503", "Unable to connect to the API"]) expect(isUnreachableError(error)).toBe(true);
    for (const error of ["the engine crashed", "prompt is too long", "authentication_failed"]) expect(isUnreachableError(error)).toBe(false);
  });
});
