import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_PATH, CRON_JOBS, ORG_DIR, SKILLS_DIR } from "../../shared/paths.js";
import { startWatchers, stopWatchers } from "../watcher.js";

/** Every edit of config.yaml or cron/jobs.json is reloaded, however the file was written. */

const cronDir = path.dirname(CRON_JOBS);
const onConfigReload = vi.fn();
const onCronReload = vi.fn();
let revision = 0;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1500));

function start(): Promise<void> {
  startWatchers({
    onConfigReload,
    onCronReload,
    onOrgChange: vi.fn(),
    onSkillsChange: vi.fn(),
    onDepartmentInstructionsChange: vi.fn(),
  });
  return settle();
}

const files = [
  { name: "config.yaml", file: CONFIG_PATH, reload: onConfigReload, content: (n: number) => `# revision${" ".repeat(n)}\n` },
  { name: "cron/jobs.json", file: CRON_JOBS, reload: onCronReload, content: (n: number) => `[${" ".repeat(n)}]\n` },
];

describe.each(files)("$name watching", ({ file, reload, content }) => {
  /** Distinct content each time, as a real edit would be. */
  const writeInPlace = () => fs.writeFileSync(file, content(++revision));
  const writeByRename = () => {
    fs.writeFileSync(`${file}.tmp`, content(++revision));
    fs.renameSync(`${file}.tmp`, file);
  };

  async function expectReload(edit: () => unknown): Promise<void> {
    reload.mockClear();
    await edit();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 5000, interval: 50 });
  }

  beforeAll(() => {
    // An instance has these. Without them their watchers watch the home directory while waiting, which hides a lost watch.
    for (const dir of [ORG_DIR, SKILLS_DIR, path.dirname(file)]) fs.mkdirSync(dir, { recursive: true });
  });
  beforeEach(async () => {
    fs.rmSync(file, { force: true });
    writeInPlace();
    await start();
    reload.mockClear();
  });
  afterEach(() => stopWatchers());
  afterAll(() => fs.rmSync(file, { force: true }));

  it("reloads on repeated edits in place and by rename", { timeout: 60_000 }, async () => {
    await expectReload(writeInPlace);
    await expectReload(writeInPlace);
    await expectReload(writeByRename);
    await expectReload(writeByRename);
    await expectReload(writeInPlace);
  });

  it("keeps reloading after the file is replaced twice in quick succession", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 3; round++) {
      await expectReload(async () => {
        writeByRename();
        // Long enough for the first rename to be noticed, short enough for the second to follow it.
        await new Promise((resolve) => setTimeout(resolve, 2));
        writeByRename();
      });
      await expectReload(writeInPlace);
    }
    await expectReload(writeByRename);
  });

  it("reloads once the file is back after being removed", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 2; round++) {
      reload.mockClear();
      fs.rmSync(file);
      await settle();
      expect(reload).not.toHaveBeenCalled();
      await expectReload(writeInPlace);
      await expectReload(writeInPlace);
    }
  });

  it("reloads a file removed and written again at once", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 3; round++) {
      await expectReload(() => {
        fs.rmSync(file);
        writeInPlace();
      });
    }
    await expectReload(writeInPlace);
  });

  it("picks up a file created after the watchers started", { timeout: 60_000 }, async () => {
    await stopWatchers();
    fs.rmSync(file);
    await start();
    expect(reload).not.toHaveBeenCalled();
    await expectReload(writeInPlace);
  });

  it("stops reloading once the watchers are stopped", { timeout: 60_000 }, async () => {
    await stopWatchers();
    writeInPlace();
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });
});

// Only the cron file has a directory of its own: config.yaml sits at the top of the instance home.
describe("cron directory replacement", () => {
  beforeAll(() => fs.mkdirSync(cronDir, { recursive: true }));
  afterEach(() => stopWatchers());
  afterAll(() => fs.rmSync(CRON_JOBS, { force: true }));

  it("follows the path when the cron directory itself is replaced", { timeout: 60_000 }, async () => {
    fs.writeFileSync(CRON_JOBS, "[]\n");
    await start();
    fs.renameSync(cronDir, `${cronDir}.old`);
    await settle();
    fs.mkdirSync(cronDir);
    const saves = [
      () => fs.writeFileSync(CRON_JOBS, "[ ]\n"),
      () => {
        fs.writeFileSync(`${CRON_JOBS}.tmp`, "[  ]\n");
        fs.renameSync(`${CRON_JOBS}.tmp`, CRON_JOBS);
      },
    ];
    for (const save of saves) {
      onCronReload.mockClear();
      save();
      await vi.waitFor(() => expect(onCronReload).toHaveBeenCalled(), { timeout: 5000, interval: 50 });
    }
    fs.rmSync(`${cronDir}.old`, { recursive: true, force: true });
  });
});
