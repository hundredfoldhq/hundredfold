import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once: the verbs' gateway pulls in the stores behind
// them, and they resolve their databases from it.
process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-app-gateway-"));

describe("the running gateway as app verbs see it", () => {
  /* A send that never landed has to come back as a refusal the caller can read:
   * `{ ok: true }` would be a lie, and a raw rejection would escape the host. */
  it("answers a send the connector rejected with the reason, not with success", async () => {
    const { hostGatewayFor } = await import("../host/context-gateway.js");
    const connectors = new Map<string, unknown>([
      ["slack", { sendMessage: async () => { throw new Error("channel_not_found"); } }],
    ]);
    const context = { connectors } as unknown as import("../../gateway/api.js").ApiContext;

    const outcome = await hostGatewayFor(context, vi.fn()).sendConnectorMessage("slack", { channel: "C1", text: "hello" });

    expect(outcome).toEqual({ ok: false, error: "channel_not_found" });
  });
});
