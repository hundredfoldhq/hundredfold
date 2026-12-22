import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateCronSchedule } from "../../cron/validation.js";
import { resolveOrgHierarchy } from "../../gateway/org-hierarchy.js";
import { scanOrg } from "../../gateway/org.js";
import { syncTemplateSkills } from "../../migrations/sync-template-skills.js";
import { logger } from "../../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { CronJob, HundredfoldConfig } from "../../shared/types.js";
import { resolveTier } from "../model-tiers.js";
import { installStarterTeam, listStarterTeams, STARTER_TEAM_IDS, starterTeamsIn, UnknownStarterTeamError } from "../starter-teams.js";

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TEMPLATE = path.join(PACKAGE, "template");
const home = HUNDREDFOLD_HOME;

function config(engine = "claude"): HundredfoldConfig {
  return { gateway: {}, engines: { default: engine, claude: {} }, connectors: {}, logging: {}, portal: { portalName: "Atlas" } } as unknown as HundredfoldConfig;
}
const install = (id: string, engine?: string) => installStarterTeam(id, { home, config: config(engine) });
const at = (...parts: string[]) => path.join(home, ...parts);
const read = (...parts: string[]) => fs.readFileSync(at(...parts), "utf-8");
const jobs = () => JSON.parse(read("cron", "jobs.json")) as CronJob[];

function put(relative: string, content: string): void {
  fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
  fs.writeFileSync(at(relative), content);
}

/** Every file in the home with its content, to compare before and after. */
function snapshot(): Record<string, string> {
  const files = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(files.map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [path.relative(home, file), fs.readFileSync(file, "utf-8")]));
}

beforeEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
});
afterEach(() => vi.restoreAllMocks());

describe.each(STARTER_TEAM_IDS)("the shipped team %s", (id) => {
  it.each(["claude", "opencode"])("loads through the real roster on %s with no warnings", (engine) => {
    const warn = vi.spyOn(logger, "warn");
    const error = vi.spyOn(logger, "error");
    const { team } = install(id, engine);
    const roster = scanOrg(config(engine));

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    for (const { name, displayName } of team.agents) expect(roster.get(name)).toMatchObject({ name, displayName, engine });
    // The studio is several departments under one lead on purpose; the roster notes that, and it changes nothing.
    expect(resolveOrgHierarchy(roster).warnings.filter((warning) => warning.type !== "cross_department")).toEqual([]);
  });

  it("lists exactly the agents it has files for", () => {
    const { team } = install(id);
    const written = [...scanOrg(config()).values()].filter((agent) => !agent.system).map((agent) => agent.name);
    expect(written.sort()).toEqual(team.agents.map((agent) => agent.name).sort());
  });

  it("reports only to, and hands work only to, colleagues who exist", () => {
    const { team } = install(id);
    const names = new Set(team.agents.map((agent) => agent.name));
    const titles = new Set(team.agents.map((agent) => agent.displayName));
    const everyTitle = listStarterTeams().flatMap((entry) => entry.agents.map((agent) => agent.displayName));
    const roster = scanOrg(config());
    const skill = fs.readdirSync(at("skills")).map((name) => read("skills", name, "SKILL.md")).join("\n");
    for (const name of names) {
      const agent = roster.get(name)!;
      if (agent.reportsTo) expect(names).toContain(agent.reportsTo);
      for (const title of everyTitle) if (`${agent.persona}\n${skill}`.includes(title)) expect(titles, `${name} names ${title}`).toContain(title);
    }
  });

  it("names only notes and skills that it brings", () => {
    install(id);
    const personas = [...scanOrg(config()).values()].filter((agent) => !agent.system).map((agent) => agent.persona).join("\n");
    for (const [note] of personas.matchAll(/knowledge\/[\w-]+\.md/g)) expect(fs.existsSync(at(note)), note).toBe(true);
    for (const [, skill] of personas.matchAll(/`([\w-]+)` skill/g)) expect(fs.existsSync(at("skills", skill!, "SKILL.md")), skill).toBe(true);
  });

  it("leaves no marker or placeholder behind", () => {
    install(id);
    for (const [file, content] of Object.entries(snapshot())) expect(content, file).not.toMatch(/^tier:|\{\{/m);
  });

  it("brings only scheduled jobs that are valid, belong to one of its agents and are switched off", () => {
    const { team } = install(id);
    if (!fs.existsSync(at("cron", "jobs.json"))) return;
    for (const job of jobs()) {
      expect(validateCronSchedule(job)).toEqual([]);
      expect(team.agents.map((agent) => agent.name)).toContain(job.employee);
      expect(job.enabled).toBe(false);
    }
  });

  it("does not use the name of a skill Hundredfold ships, which would be overwritten at the next start", () => {
    install(id);
    const shipped = fs.readdirSync(path.join(TEMPLATE, "skills"));
    expect(fs.readdirSync(at("skills")).filter((name) => shipped.includes(name))).toEqual([]);
  });
});

it("gives no two teams an agent of the same name, so that both can be installed", () => {
  const names = listStarterTeams().flatMap((team) => team.agents.map((agent) => agent.name));
  expect(new Set(names).size).toBe(names.length);
});

describe("installing a team", () => {
  it("changes nothing the second time", () => {
    const first = install("software-team");
    const before = snapshot();
    const second = install("software-team");

    expect(first.skipped).toEqual([]);
    expect(second.added).toEqual([]);
    expect(second.skipped.length).toBeGreaterThanOrEqual(first.added.length - 1);
    expect(snapshot()).toEqual(before);
  });

  it("leaves the user's own files, skills, notes and jobs as they are, and says so", () => {
    put("org/engineering/department.yaml", "name: engineering\ndisplayName: Our engineers\n");
    put("skills/software-team-review/SKILL.md", "ours");
    put("knowledge/software-team.md", "ours");
    put("cron/jobs.json", JSON.stringify([{ id: "Software-Team-Monday-Round-Up", name: "Ours", enabled: true, schedule: "0 1 * * *", prompt: "ours" }]));
    const before = snapshot();

    const { skipped, jobs: added } = install("software-team");

    expect(skipped.sort()).toEqual(["cron job software-team-monday-round-up", "knowledge/software-team.md", "org/engineering/department.yaml", "skills/software-team-review"]);
    expect(added).toEqual([]);
    expect(snapshot()).toMatchObject(before);
  });

  it("keeps an agent of the same name that lives in another folder, instead of replacing it on the roster", () => {
    put("org/science/lead.yaml", "name: research-lead\ndepartment: science\npersona: ours\n");
    const { skipped } = install("research-desk");
    expect(skipped).toEqual(["org/science/lead.yaml"]);
    expect(scanOrg(config()).get("research-lead")?.persona).toBe("ours");
  });

  it("adds its jobs beside the ones already there", () => {
    const own = { id: "mine", name: "Mine", enabled: true, schedule: "0 1 * * *", prompt: "ours" };
    put("cron/jobs.json", JSON.stringify([own]));
    install("research-desk");
    expect(jobs()[0]).toEqual(own);
    expect(jobs()).toHaveLength(2);
  });

  it("takes everything back out when it cannot finish", () => {
    put("org/science/lead.yaml", "name: someone\npersona: ours\n");
    put("cron/jobs.json", "[ not json");
    const before = snapshot();
    expect(() => install("software-team")).toThrow(/cron\/jobs\.json/);
    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(at("org", "engineering"))).toBe(false);
  });

  it.each(["", "nope", "../template", "software-team/../research-desk", "/etc", "__proto__"])("refuses the id %j and writes nothing", (id) => {
    expect(() => install(id)).toThrow(UnknownStarterTeamError);
    expect(snapshot()).toEqual({});
  });

  it("is not touched by the skill sync that runs at every start", () => {
    put("config.yaml", yaml.dump({ hundredfold: { version: "0.0.1" }, portal: { portalName: "Atlas" } }));
    syncTemplateSkills({ instanceHome: home, templateDir: TEMPLATE, packageVersion: "0.0.1" });
    install("software-team");
    put("skills/software-team-review/SKILL.md", "edited by the user");
    syncTemplateSkills({ instanceHome: home, templateDir: TEMPLATE, packageVersion: "0.0.2" });
    expect(read("skills", "software-team-review", "SKILL.md")).toBe("edited by the user");
  });
});

describe("starterTeamsIn", () => {
  it("works out from the roster which teams a home has", () => {
    const installed = () => starterTeamsIn(home).filter((team) => team.installed).map((team) => team.id);
    expect(installed()).toEqual([]);
    install("product-studio");
    expect(installed()).toEqual(["product-studio"]);
  });
});

describe("the model an agent gets", () => {
  const agent = (file: string) => yaml.load(read("org", "engineering", file)) as { engine: string; model?: string };
  const offering = (...ids: string[]) => ({ defaultModel: ids[0] ?? "", models: ids.map((id) => ({ id, label: id, supportsEffort: false, effortLevels: [] })) });

  it("is a Claude model that suits its tier on Claude", () => {
    install("software-team");
    expect(agent("principal-developer.yaml")).toMatchObject({ engine: "claude", model: "opus" });
    expect(agent("senior-developer.yaml")).toMatchObject({ engine: "claude", model: "sonnet" });
    expect(agent("junior-developer.yaml")).toMatchObject({ engine: "claude", model: "haiku" });
  });

  it("is left to the engine's own default on any other engine", () => {
    install("software-team", "codex");
    expect(agent("principal-developer.yaml").engine).toBe("codex");
    expect(agent("principal-developer.yaml")).not.toHaveProperty("model");
  });

  it.each([
    ["light", offering("opus", "sonnet"), "sonnet"],
    ["strong", offering("haiku", "sonnet"), "sonnet"],
    ["standard", offering("haiku", "opus"), "opus"],
    ["strong", offering("claude-opus-4-8", "opus"), "opus"],
    ["strong", offering("claude-opus-4-8", "sonnet"), "claude-opus-4-8"],
    ["light", offering("something-else"), "something-else"],
    ["light", undefined, undefined],
  ] as const)("for %s, from what the home offers, is the nearest there is", (tier, offered, expected) => {
    expect(resolveTier(tier, offered)).toBe(expected);
  });
});
