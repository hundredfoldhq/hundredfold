import { beforeEach, describe, expect, it } from "vitest";
import { apiContext, connectorMessage, connectorStub, createTestHome, engineResult, eventually, testConfig } from "./helpers/turn-parity-harness.js";

createTestHome("hundredfold-connector-typing-");
const { initDb } = await import("../../shared/db.js");
const { SessionManager } = await import("../manager.js");
const { getSessionBySessionKey } = await import("../registry.js");
const { interruptSessionTurn } = await import("../../gateway/session-interrupt.js");

beforeEach(() => { initDb().exec("DELETE FROM messages; DELETE FROM sessions"); });

describe("a connector's turnEnded", () => {
  /** A turn that is working until `release`, or until its engine is killed. */
  async function working() {
    let release = () => {};
    const engine = {
      name: "claude",
      run: () => new Promise((resolve) => { release = () => resolve(engineResult({ result: "answer" })); }),
      isAlive: () => true,
      kill: () => release(),
      killAll: () => {},
    };
    const manager = new SessionManager(testConfig(), new Map([["claude", engine]]) as never, "typing-boot");
    const statuses: string[] = [];
    const connector = connectorStub();
    connector.setTypingStatus = async (_channel, _thread, status) => { statuses.push(status); };
    const ended: Array<string | undefined> = [];
    connector.turnEnded = (target) => { ended.push(target.channel); };
    const turn = manager.route(connectorMessage("chat:1", "a long job"), connector);
    await eventually(() => statuses.length === 1);
    return { manager, connector, statuses, ended, turn, release: () => release() };
  }

  it("is called once when the turn answers, after its typing status is cleared", async () => {
    const { statuses, ended, turn, release } = await working();
    release();
    await turn;
    expect(statuses).toEqual(["is thinking...", ""]);
    expect(ended).toEqual(["c1"]);
  });

  it("is called when /new ends the turn, whose typing status nothing clears", async () => {
    const { manager, connector, statuses, ended, turn } = await working();
    await manager.route(connectorMessage("chat:1", "/new"), connector);
    await turn;
    expect(statuses).toEqual(["is thinking..."]);
    expect(ended).toEqual(["c1"]);
  });

  it("is called when the turn is stopped, whose typing status nothing clears", async () => {
    const { manager, statuses, ended, turn } = await working();
    interruptSessionTurn(apiContext(manager, testConfig()) as never, getSessionBySessionKey("chat:1")!, "Interrupted: stopped", "Stopped");
    await turn;
    expect(statuses).toEqual(["is thinking..."]);
    expect(ended).toEqual(["c1"]);
  });
});
