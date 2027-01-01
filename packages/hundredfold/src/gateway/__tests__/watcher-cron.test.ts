import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CRON_JOBS } from "../../shared/paths.js";
import { startWatchers, stopWatchers } from "../watcher.js";

/** Every edit of cron/jobs.json reloads the scheduler, however the file was written. */

const cronDir = path.dirname(CRON_JOBS);
const onCronReload = vi.fn();
let revision = 0;

/** Distinct content each time, as a real edit would be. */
const nextContent = () => `[${" ".repeat(++revision)}]\n`;
const writeInPlace = () => fs.writeFileSync(CRON_JOBS, nextContent());
const writeByRename = () => {
  fs.writeFileSync(`${CRON_JOBS}.tmp`, nextContent());
  fs.renameSync(`${CRON_JOBS}.tmp`, CRON_JOBS);
};

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1500));

async function expectReload(edit: () => void): Promise<void> {
  onCronReload.mockClear();
  edit();
  await vi.waitFor(() => expect(onCronReload).toHaveBeenCalled(), { timeout: 5000, interval: 50 });
}

function start(): Promise<void> {
  startWatchers({
    onConfigReload: vi.fn(),
    onCronReload,
    onOrgChange: vi.fn(),
    onSkillsChange: vi.fn(),
    onDepartmentInstructionsChange: vi.fn(),
  });
  return settle();
}

describe("cron/jobs.json watching", { timeout: 60_000 }, () => {
  beforeAll(() => fs.mkdirSync(cronDir, { recursive: true }));
  beforeEach(async () => {
    fs.rmSync(CRON_JOBS, { force: true });
    writeInPlace();
    await start();
    onCronReload.mockClear();
  });
  afterEach(() => stopWatchers());
  afterAll(() => fs.rmSync(CRON_JOBS, { force: true }));

  it("reloads on repeated edits in place and by rename", async () => {
    await expectReload(writeInPlace);
    await expectReload(writeInPlace);
    await expectReload(writeByRename);
    await expectReload(writeByRename);
    await expectReload(writeInPlace);
  });

  it("keeps reloading after the file is replaced twice in quick succession", async () => {
    await expectReload(() => {
      writeByRename();
      writeByRename();
    });
    await expectReload(writeInPlace);
    await expectReload(writeByRename);
  });

  it("reloads once the file is back after being removed", async () => {
    fs.rmSync(CRON_JOBS);
    await settle();
    expect(onCronReload).not.toHaveBeenCalled();
    await expectReload(writeInPlace);
    await expectReload(writeInPlace);
  });

  it("follows the path when the cron directory itself is replaced", async () => {
    fs.renameSync(cronDir, `${cronDir}.old`);
    await settle();
    fs.mkdirSync(cronDir);
    await expectReload(writeInPlace);
    await expectReload(writeByRename);
    fs.rmSync(`${cronDir}.old`, { recursive: true, force: true });
  });

  it("picks up a jobs file created after the gateway started", async () => {
    await stopWatchers();
    fs.rmSync(CRON_JOBS);
    await start();
    expect(onCronReload).not.toHaveBeenCalled();
    await expectReload(writeInPlace);
  });

  it("stops reloading once the watchers are stopped", async () => {
    await stopWatchers();
    writeInPlace();
    await settle();
    expect(onCronReload).not.toHaveBeenCalled();
  });
});
