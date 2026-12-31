import { afterEach, describe, expect, it } from "vitest";
import { pidListensOn } from "../pid-listens.js";
import { startListener, startStranger, stopStandIns } from "./helpers/stand-in-gateway.js";

describe("pidListensOn", () => {
  afterEach(stopStandIns);

  it("tells the process that listens on a port from one that does not", async () => {
    const { pid, port } = await startListener();
    expect(pidListensOn(pid, port)).toBe(true);
    expect(pidListensOn(await startStranger(), port)).toBe(false);
  });
});
