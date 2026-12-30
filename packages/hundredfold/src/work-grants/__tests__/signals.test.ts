import { afterEach, expect, it, vi } from "vitest";
import { onEndSignals, signalsHandled } from "../work.js";

vi.mock("../process-identity.js", () => ({ inForeground: () => true }));

let release = () => {};
afterEach(() => release());

it("does not take a Ctrl-C handled just after a start for one the child got: it may be older than the child", async () => {
  const told: [boolean, boolean][] = [];
  release = onEndSignals((_signal, childHasIt, early) => told.push([childHasIt, early]));
  process.emit("SIGINT");
  await new Promise((resolve) => setImmediate(resolve));
  process.emit("SIGINT");
  await signalsHandled();
  process.emit("SIGINT");
  process.emit("SIGTERM");
  expect(told).toEqual([[false, true], [false, true], [true, false], [false, false]]);
});
