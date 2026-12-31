import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHomeGatewayRunning } from "../home-gateway.js";
import { pidListensOn } from "../pid-listens.js";
import { startStranger, stopStandIns } from "./helpers/stand-in-gateway.js";

vi.mock("../pid-listens.js", () => ({ pidListensOn: vi.fn() }));

const PORT = 7790;
let home: string;
let pid: number;

const answer = (listens: boolean | undefined): void => { vi.mocked(pidListensOn).mockReturnValue(listens); };
const writeRecord = ({ old = true, recorded = pid } = {}): void => {
  const file = path.join(home, "gateway.json");
  fs.writeFileSync(file, JSON.stringify({ port: PORT, secret: "s", pid: recorded, identities: {} }));
  if (old) fs.utimesSync(file, new Date(0), new Date(0));
};
const running = (ifUnreadable: boolean): boolean => isHomeGatewayRunning(home, { ifUnreadable });

const makeHome = async (): Promise<void> => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "home-gateway-unreadable-")));
  pid = await startStranger();
};
const cleanUp = async (): Promise<void> => {
  vi.unstubAllGlobals();
  vi.mocked(pidListensOn).mockReset();
  await stopStandIns();
  fs.rmSync(home, { recursive: true, force: true });
};

/** Another user's process, or one whose descriptors are closed to us: its command is read, its port is not. */
describe.skipIf(process.platform === "win32")("where the port a process holds cannot be read", () => {
  beforeEach(makeHome);
  afterEach(cleanUp);

  it("answers ifUnreadable for a command that is not one we know", () => {
    answer(undefined);
    writeRecord({ old: false });
    expect(running(false)).toBe(false);
    expect(running(true)).toBe(true);
  });
});

/** Windows: neither an identity, a command line nor an environment is read, so the port is all there is. */
describe("where nothing can be read of a process", () => {
  beforeEach(async () => {
    await makeHome();
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
  });
  afterEach(cleanUp);

  it.each([true, false])("takes the recorded process that holds the recorded port (ifUnreadable %s)", (ifUnreadable) => {
    answer(true);
    writeRecord();
    expect(running(ifUnreadable)).toBe(true);
    expect(pidListensOn).toHaveBeenCalledWith(pid, PORT);
  });

  it.each([true, false])("does not take one that does not, as after a foreground gateway was ended (ifUnreadable %s)", (ifUnreadable) => {
    answer(false);
    writeRecord();
    fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
    expect(running(ifUnreadable)).toBe(false);
  });

  it("takes a gateway that wrote its record just now and does not listen yet", () => {
    answer(false);
    writeRecord({ old: false });
    expect(running(false)).toBe(true);
  });

  it("answers ifUnreadable when the port cannot be read either", () => {
    answer(undefined);
    writeRecord();
    expect(running(false)).toBe(false);
    expect(running(true)).toBe(true);
  });

  it("takes the PID file's number while no record names it", () => {
    answer(false);
    fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
    expect(running(false)).toBe(true);
    writeRecord({ recorded: 2 ** 30 });
    expect(running(false)).toBe(true);
  });
});
