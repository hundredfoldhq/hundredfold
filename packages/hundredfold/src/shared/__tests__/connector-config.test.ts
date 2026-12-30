import { describe, expect, it } from "vitest";
import { connectorProblems } from "../connector-config.js";

describe("connectorProblems", () => {
  it("finds nothing wrong with addressing on a Telegram connector, or off anywhere", () => {
    expect(connectorProblems(undefined)).toEqual([]);
    expect(connectorProblems({
      telegram: { addressEmployees: true },
      slack: { addressEmployees: false },
      instances: [{ id: "a", type: "telegram", addressEmployees: true }, { id: "b", type: "discord" }],
    })).toEqual([]);
  });

  it("names each connector on which it has no effect", () => {
    const problems = connectorProblems({
      slack: { addressEmployees: true },
      telegram: { addressEmployees: "yes" },
      instances: [{ id: "a", type: "whatsapp", addressEmployees: true }],
    });
    expect(problems).toEqual([
      "connectors.slack.addressEmployees has no effect: only a Telegram connector can address employees",
      "connectors.telegram.addressEmployees must be true or false, so it is off",
      "connectors.instances[0].addressEmployees has no effect: only a Telegram connector can address employees",
    ]);
  });
});
