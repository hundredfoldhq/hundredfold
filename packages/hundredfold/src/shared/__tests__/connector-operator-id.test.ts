import { describe, expect, it } from "vitest";
import { connectorProblems, connectorSettings, operatorIdOf } from "../connector-config.js";

describe("a connector's operatorId", () => {
  it.each([
    ["telegram", 123456789, "123456789"], ["telegram", "123456789", "123456789"], ["telegram", -100200, undefined], ["telegram", "@name", undefined],
    ["slack", "U012AB3CD", "U012AB3CD"], ["slack", "W012AB3CD", "W012AB3CD"], ["slack", "C012AB3CD", undefined], ["slack", "someone", undefined],
    ["discord", "123456789012345678", "123456789012345678"], ["discord", 123456789012345678, undefined],
    ["whatsapp", "447700900000@s.whatsapp.net", "447700900000@s.whatsapp.net"], ["whatsapp", "447700900000", undefined], ["whatsapp", "1-2@g.us", undefined],
    ["telegram", undefined, undefined], ["telegram", "", undefined], ["telegram", ["123456789"], undefined], ["other", "123456789", undefined],
  ])("%s %j", (type, value, expected) => {
    expect(operatorIdOf(type, value)).toBe(expected);
  });

  it("is said to be wrong where it is, and nothing is said of an unset one", () => {
    expect(connectorProblems({ telegram: { botToken: "t", operatorId: "me" }, instances: [{ id: "two", type: "slack", operatorId: "U012AB3CD" }] }))
      .toEqual([expect.stringContaining("connectors.telegram.operatorId is not a Telegram user id")]);
    expect(connectorProblems({ telegram: { botToken: "t" }, instances: [{ id: "two", type: "discord", operatorId: null }] })).toEqual([]);
  });

  it("is read from the block the gateway starts under that id", () => {
    const connectors = {
      telegram: { botToken: "t", operatorId: 1 }, slack: { operatorId: "U012AB3CD" },
      instances: [{ id: "slack", type: "slack", operatorId: "U999ZZZZ" }, { id: "telegram", type: "telegram", operatorId: 2 }],
    };
    expect(connectorSettings(connectors, "telegram")?.settings.operatorId).toBe(1);
    // A top-level block that starts nothing leaves the id to the instance.
    expect(connectorSettings(connectors, "slack")?.settings.operatorId).toBe("U999ZZZZ");
    expect(connectorSettings(connectors, "discord")).toBeUndefined();
    expect(connectorSettings(connectors, "constructor")).toBeUndefined();
  });
});
