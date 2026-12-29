import { afterEach, expect, it, vi } from "vitest";
import { onEndSignals, signalsHandled } from "../work.js";

vi.mock("../process-identity.js", () => ({ inForeground: () => true }));

let release = () => {};
afterEach(() => release());

it("does not take a Ctrl-C handled just after a start for one the child got: it may be older than the child", async () => {
  const childHasIt: boolean[] = [];
  release = onEndSignals((_signal, has) => childHasIt.push(has));
  process.emit("SIGINT");
  await new Promise((resolve) => setImmediate(resolve));
  process.emit("SIGINT");
  await signalsHandled();
  process.emit("SIGINT");
  process.emit("SIGTERM");
  expect(childHasIt).toEqual([false, false, true, false]);
});
