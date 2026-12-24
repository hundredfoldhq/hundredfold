import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_PATH, HUNDREDFOLD_HOME, ORG_DIR } from "../../shared/paths.js";
import { __closeDbForTest } from "../../shared/db.js";
import { createWorkItem } from "../../work-items/store.js";
import { addTeam, askForTeam } from "../setup-team.js";
import { runSetup } from "../setup.js";

function reporter() {
  const lines: string[] = [];
  const say = (kind: string) => (message: string) => { lines.push(`${kind} ${message}`); };
  return { report: { ok: say("ok"), warn: say("warn"), info: say("info") }, text: () => lines.join("\n") };
}

beforeEach(() => {
  __closeDbForTest();
  fs.rmSync(HUNDREDFOLD_HOME, { recursive: true, force: true });
  fs.mkdirSync(HUNDREDFOLD_HOME, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, "gateway:\n  port: 7799\nengines:\n  default: opencode\n  claude:\n    bin: claude\n" + `  opencode:\n    bin: ${JSON.stringify(process.execPath)}\n`);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("setup --team with an unknown id", () => {
  it("lists the ids, fails, and stops before --force deletes the home", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await runSetup({ team: "sofware-team", force: true });
    const said = error.mock.calls.flat().join("\n");
    for (const id of ["sofware-team", "software-team"]) expect(said).toContain(id);
    expect(process.exitCode).toBe(1);
    expect(fs.existsSync(CONFIG_PATH)).toBe(true);
    expect(fs.existsSync(ORG_DIR)).toBe(false);
  });
});

describe("addTeam", () => {
  it("adds a team to an existing home on that home's engine, and has nothing to add the second time", () => {
    const first = reporter();
    expect(addTeam("software-team", first.report)).toBe(true);
    expect(fs.readFileSync(path.join(ORG_DIR, "engineering", "senior-developer.yaml"), "utf-8")).toMatch(/^engine: opencode$/m);
    expect(first.text()).toContain("ok Software team: Principal Developer, ");
    expect(first.text()).toMatch(/info Board hooks added, switched on: software-team-first-look, software-team-clean-up\ninfo .*uses your AI account/);
    expect(first.text()).toContain("Scheduled job added, switched off");
    expect(fs.readFileSync(CONFIG_PATH, "utf-8")).toMatch(/^ {2}- name: software-team-first-look$/m);

    const second = reporter();
    expect(addTeam("software-team", second.report)).toBe(true);
    expect(second.text()).toBe("ok Software team: already here, nothing to add");
  });

  it("waits for an engine, because the team would keep one that is not there", () => {
    fs.writeFileSync(CONFIG_PATH, "engines:\n  default: codex\n  codex:\n    bin: /nowhere/codex\n  claude:\n    bin: claude\n");
    const { report, text } = reporter();
    expect(addTeam("software-team", report)).toBe(false);
    expect(text()).toMatch(/warn Could not add the team: codex is not installed/);
    expect(fs.existsSync(ORG_DIR)).toBe(false);
  });

  it("says why when it cannot, and reports the failure", () => {
    fs.mkdirSync(path.join(HUNDREDFOLD_HOME, "cron"));
    fs.writeFileSync(path.join(HUNDREDFOLD_HOME, "cron", "jobs.json"), "{");
    const { report, text } = reporter();
    expect(addTeam("software-team", report)).toBe(false);
    expect(text()).toMatch(/warn Could not add the team: cron\/jobs\.json/);
  });
});

describe("addTeam on a board that has the department already", () => {
  it("adds the hook switched off and says why", () => {
    createWorkItem({ title: "Ours", department: "engineering" });
    const { report, text } = reporter();
    expect(addTeam("software-team", report)).toBe(true);
    expect(text()).toMatch(/Board hooks added, switched off: .*\ninfo .*already have an Engineering department/);
  });
});

describe("askForTeam", () => {
  const answering = (...answers: string[]) => async (_question: string, fallback: string) => answers.shift() || fallback;

  it.each([
    [[""], undefined],
    [["1"], undefined],
    [["2"], "software-team"],
    [["Software-Team"], "software-team"],
    [["9", "0", "2"], "software-team"],
  ])("answers %j with %s", async (answers, expected) => {
    expect(await askForTeam(answering(...answers), reporter().report)).toBe(expected);
  });

  it("says what the team starts by itself before the answer", async () => {
    const { report, text } = reporter();
    await askForTeam(async () => {
      expect(text()).toMatch(/board hooks start the Release Engineer.*uses your AI account/);
      return "1";
    }, report);
  });
});
