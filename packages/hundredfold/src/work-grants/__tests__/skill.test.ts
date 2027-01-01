import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syncTemplateSkills } from "../../migrations/sync-template-skills.js";
import { generateStageFileSet, STAGE_SKILLS_DIR } from "../../gateway/department-stage/file-set.js";
import { followSkillSwitches } from "../../gateway/follow-skill-switches.js";
import { isShippedSkill } from "../../gateway/shipped-skills.js";
import { setWorkGrantsSwitch, withWorkGrantsSkill, WORK_GRANTS_SKILL } from "../skill.js";
import { syncShippedSkills } from "../../migrations/sync-on-boot.js";
import { syncSkillSymlinks } from "../../gateway/watcher.js";

vi.mock("../../migrations/sync-on-boot.js", () => ({ syncShippedSkills: vi.fn() }));
vi.mock("../../gateway/watcher.js", () => ({ syncSkillSymlinks: vi.fn() }));
// From source the template is not where `TEMPLATE_DIR` looks for it, which is for the built tree.
vi.mock("../../shared/paths.js", async (original) => ({
  ...await original<object>(),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

const templateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../template");
const roots: string[] = [];

function home(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-grant-skill-"));
  roots.push(root);
  return root;
}

function syncWith(instanceHome: string, enabled: boolean | undefined) {
  const block = enabled === undefined ? "" : `workGrants:\n  enabled: ${enabled}\n`;
  fs.writeFileSync(path.join(instanceHome, "config.yaml"), `hundredfold:\n  version: "1.0.0"\n${block}`);
  return syncTemplateSkills({ instanceHome, templateDir, packageVersion: "1.0.0" });
}

const skillFile = (instanceHome: string) => path.join(instanceHome, "skills", WORK_GRANTS_SKILL, "SKILL.md");

afterEach(() => {
  setWorkGrantsSwitch(() => false);
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("the work-grants skill", () => {
  it("is on disk only while the feature is on", () => {
    const instanceHome = home();
    expect(syncWith(instanceHome, undefined).added).not.toContain(WORK_GRANTS_SKILL);
    expect(fs.existsSync(skillFile(instanceHome))).toBe(false);

    expect(syncWith(instanceHome, true).added).toEqual([WORK_GRANTS_SKILL]);
    expect(fs.readFileSync(skillFile(instanceHome), "utf-8")).toContain("hundredfold grant run --");

    expect(syncWith(instanceHome, false).removed).toEqual([WORK_GRANTS_SKILL]);
    expect(fs.existsSync(path.dirname(skillFile(instanceHome)))).toBe(false);
  });

  it("leaves an operator's own skill of that name alone while the feature has never been on", () => {
    const instanceHome = home();
    fs.mkdirSync(path.dirname(skillFile(instanceHome)), { recursive: true });
    fs.writeFileSync(skillFile(instanceHome), "mine\n");
    syncWith(instanceHome, false);
    syncWith(instanceHome, false);
    expect(fs.readFileSync(skillFile(instanceHome), "utf-8")).toBe("mine\n");
  });

  it("follows the switch at a config reload, and only when it moves", () => {
    followSkillSwitches({}, { workGrants: { enabled: false } });
    followSkillSwitches({ workGrants: { enabled: true } }, { workGrants: { enabled: true, wrap: false } });
    followSkillSwitches({}, { gateway: { notesEnabled: true } });
    expect(syncShippedSkills).not.toHaveBeenCalled();
    followSkillSwitches({}, { workGrants: { enabled: true } });
    followSkillSwitches({ workGrants: { enabled: true } }, {});
    followSkillSwitches({}, { gateway: { notesEnabled: false } });
    followSkillSwitches({ gateway: { notesEnabled: false } }, {});
    expect(syncShippedSkills).toHaveBeenCalledTimes(4);
    expect(syncSkillSymlinks).toHaveBeenCalledTimes(4);
  });

  it("does not let a skill it cannot write stop the reload", () => {
    vi.mocked(syncShippedSkills).mockImplementationOnce(() => { throw new Error("read-only file system"); });
    expect(() => followSkillSwitches({}, { workGrants: { enabled: true } })).not.toThrow();
  });

  it("counts as shipped, so that it cannot be edited or removed, only while the feature is on", () => {
    expect(isShippedSkill(WORK_GRANTS_SKILL)).toBe(false);
    setWorkGrantsSwitch(() => true);
    expect(isShippedSkill(WORK_GRANTS_SKILL)).toBe(true);
  });

  it("is offered to a scoped department while the feature is on, whatever its allow-list", () => {
    const instanceHome = home();
    syncWith(instanceHome, true);
    const stage = () => [...generateStageFileSet({ home: instanceHome, slug: "ops", definition: { skills: [], instructions: "department" } }).files.keys()];
    expect(stage().filter((file) => file.startsWith(STAGE_SKILLS_DIR))).toEqual([]);
    setWorkGrantsSwitch(() => true);
    expect(stage()).toContain(`${STAGE_SKILLS_DIR}/${WORK_GRANTS_SKILL}/SKILL.md`);
    expect(withWorkGrantsSkill(["a", WORK_GRANTS_SKILL])).toEqual(["a", WORK_GRANTS_SKILL]);
  });
});
