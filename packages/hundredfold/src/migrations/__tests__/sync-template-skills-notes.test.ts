import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { syncTemplateSkills } from "../sync-template-skills.js";

const templateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../template");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function home(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-notes-skill-"));
  roots.push(root);
  return root;
}

/** The skill an instance ends up with when its config says this about Notes. */
function skillWith(instanceHome: string, enabled: boolean | undefined): string {
  const block = enabled === undefined ? "" : `gateway:\n  notesEnabled: ${enabled}\n`;
  fs.writeFileSync(path.join(instanceHome, "config.yaml"), `hundredfold:\n  version: "1.0.0"\n${block}`);
  syncTemplateSkills({ instanceHome, templateDir, packageVersion: "1.0.0" });
  return fs.readFileSync(path.join(instanceHome, "skills/notes/SKILL.md"), "utf-8");
}

describe("the notes skill", () => {
  it("tells of people's notes only where Notes are on, and follows the switch both ways", () => {
    const instanceHome = home();
    expect(skillWith(instanceHome, undefined)).toContain("people:");
    const without = skillWith(instanceHome, false);
    expect(without).not.toMatch(/people|person/i);
    expect(without).toContain("pass its returned revision as expectedRevision");
    expect(skillWith(instanceHome, true)).toContain("people:");
  });

  it("has a description no longer with people's notes than a skill may cost every chat", () => {
    const description = (root: string) =>
      /^description: (.*)$/m.exec(fs.readFileSync(path.join(templateDir, root, "notes/SKILL.md"), "utf-8"))![1]!;
    expect(description("skills").length).toBeLessThanOrEqual(description("notes-off/skills").length);
  });
});
