import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateCronSchedule } from "../../cron/validation.js";
import { resolveOrgHierarchy } from "../../gateway/org-hierarchy.js";
import { scanOrg } from "../../gateway/org.js";
import { syncTemplateSkills } from "../../migrations/sync-template-skills.js";
import { expectPosixMode } from "../../shared/test-support/posix-mode.js";
import { hooksProblems, runnableHooks } from "../../shared/board-hooks-config.js";
import { logger } from "../../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { CronJob, HundredfoldConfig } from "../../shared/types.js";
import { resolveTier } from "../model-tiers.js";
import { installStarterTeam, STARTER_TEAM_IDS, starterTeamsIn, TeamNeedsEngineError, UnknownStarterTeamError } from "../starter-teams.js";

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TEMPLATE = path.join(PACKAGE, "template");
const home = HUNDREDFOLD_HOME;

function config(engine = "claude"): HundredfoldConfig {
  return { gateway: {}, engines: { default: engine, claude: {}, [engine]: { bin: process.execPath } }, connectors: {}, logging: {}, portal: { portalName: "Atlas" } } as unknown as HundredfoldConfig;
}
/** Departments the board has Todos in. */
let onTheBoard: string[] = [];
const hasTodos = (department: string) => onTheBoard.includes(department);
const install = (id: string, engine?: string) => installStarterTeam(id, { home, config: config(engine), hasTodos });
const CONFIG = "# ours\nengines:\n  claude: {} # signed in\n\nconnectors:\n  slack:\n    token: ${SLACK_TOKEN}\n";
const HOOKS = ["software-team-first-look", "software-team-clean-up"];
const allHooks = (enabled: boolean) => HOOKS.map((name) => ({ name, enabled }));
const hooks = () => (yaml.load(read("config.yaml")) as { hooks?: { name: string; enabled?: boolean }[] }).hooks ?? [];
const at = (...parts: string[]) => path.join(home, ...parts);
const read = (...parts: string[]) => fs.readFileSync(at(...parts), "utf-8");
const jobs = () => JSON.parse(read("cron", "jobs.json")) as CronJob[];

function put(relative: string, content: string): void {
  fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
  fs.writeFileSync(at(relative), content);
}

/** An empty home, as setup leaves it before a team is added: it has a config.yaml. */
function emptyHome(): void {
  fs.rmSync(home, { recursive: true, force: true });
  put("config.yaml", CONFIG);
}

/** Everything in the home, to compare before and after: each file with its content, and each folder. */
function snapshot(): Record<string, string> {
  const entries = fs.readdirSync(home, { recursive: true, withFileTypes: true });
  return Object.fromEntries(entries.map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    return [path.relative(home, full), entry.isFile() ? fs.readFileSync(full, "utf-8") : "(folder)"];
  }));
}

/** Let `method` work until its nth call, which fails as a full disk does: a file that was opened stays, empty. */
function failOn(method: "writeFileSync" | "mkdirSync" | "openSync" | "renameSync" | "copyFileSync", nth: number): { failed: () => boolean } {
  const real = fs[method] as (...args: unknown[]) => unknown;
  let calls = 0;
  vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
    calls += 1;
    if (calls !== nth) return real(...args);
    if (method === "writeFileSync" && typeof args[0] === "string") real(args[0], "", args[2]);
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  }) as never);
  return { failed: () => calls >= nth };
}

beforeEach(() => {
  emptyHome();
  onTheBoard = [];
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
    expect(resolveOrgHierarchy(roster).warnings).toEqual([]);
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
    const roster = scanOrg(config());
    const skill = fs.readdirSync(at("skills")).map((name) => read("skills", name, "SKILL.md")).join("\n");
    const title = /\b(?:Principal|Senior|Junior|Release|Lead|Code) (?:Developer|QA|Engineer|Reviewer)\b/g;
    for (const name of names) {
      const agent = roster.get(name)!;
      if (agent.reportsTo) expect(names).toContain(agent.reportsTo);
      for (const [named] of `${agent.persona}\n${skill}`.matchAll(title)) expect(titles, `${name} names ${named}`).toContain(named);
    }
  });

  it("names only notes and skills that it brings", () => {
    install(id);
    const personas = [...scanOrg(config()).values()].filter((agent) => !agent.system).map((agent) => agent.persona).join("\n");
    for (const [note] of personas.matchAll(/knowledge\/[\w-]+\.md/g)) expect(fs.existsSync(at(note)), note).toBe(true);
    for (const [skill] of personas.matchAll(/skills\/[\w-]+\/SKILL\.md/g)) expect(fs.existsSync(at(skill)), skill).toBe(true);
  });

  it("tells every agent to read the team's way of working and its note first", () => {
    const { team } = install(id);
    for (const { name } of team.agents) {
      const persona = scanOrg(config()).get(name)!.persona;
      expect(persona, name).toContain(`skills/${id}/SKILL.md`);
      expect(persona, name).toContain(`knowledge/${id}.md`);
    }
  });

  it("brings only board hooks that work, watch its own departments and start one of its agents", () => {
    const { team, hooks: added } = install(id);
    const installed = runnableHooks({ hooks: hooks() }).map(({ hook }) => hook);
    expect(hooksProblems(hooks())).toEqual([]);
    expect(installed.map((hook) => hook.name)).toEqual(added.map((hook) => hook.name));
    for (const hook of installed) {
      expect(team.agents.map((agent) => agent.name)).toContain(hook.action.spawn?.employee);
      for (const department of [hook.match?.department].flat()) expect(fs.existsSync(at("org", department!, "department.yaml"))).toBe(true);
    }
  });

  it("leaves no marker or placeholder behind", () => {
    install(id);
    for (const [file, content] of Object.entries(snapshot()).filter(([file]) => file !== "config.yaml")) expect(content, file).not.toMatch(/^tier:|\{\{/m);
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

describe("installing a team", () => {
  it("changes nothing the second time", () => {
    const first = install("software-team");
    const before = snapshot();
    const second = install("software-team");

    expect(first.skipped).toEqual([]);
    expect(second.added).toEqual([]);
    expect(second.skipped.length).toBeGreaterThanOrEqual(first.added.length - 1);
    expect(second.skipped).toEqual(expect.arrayContaining(HOOKS.map((name) => `board hook ${name}`)));
    expect(snapshot()).toEqual(before);
  });

  it("leaves the user's own files, skills, notes and jobs as they are, and says so", () => {
    put("org/engineering/department.yaml", "name: engineering\ndisplayName: Our engineers\n");
    put("skills/software-team/SKILL.md", "ours");
    put("knowledge/software-team.md", "ours");
    put("cron/jobs.json", JSON.stringify([{ id: "Software-Team-Monday-Round-Up", name: "Ours", enabled: true, schedule: "0 1 * * *", prompt: "ours" }]));
    const before = snapshot();

    const { skipped, jobs: added } = install("software-team");

    expect(skipped.sort()).toEqual(["cron job software-team-monday-round-up", "knowledge/software-team.md", "org/engineering/department.yaml", "skills/software-team"]);
    expect(added).toEqual([]);
    expect(snapshot()).toMatchObject({ ...before, "config.yaml": expect.stringContaining(CONFIG.trim()) });
  });

  it("keeps an agent of the same name that lives in another folder, instead of replacing it on the roster", () => {
    put("org/web/lead.yaml", "name: senior-developer\ndepartment: web\npersona: ours\n");
    const { skipped } = install("software-team");
    expect(skipped).toEqual(["org/web/lead.yaml"]);
    expect(scanOrg(config()).get("senior-developer")?.persona).toBe("ours");
  });

  it("adds its jobs beside the ones already there", () => {
    const own = { id: "mine", name: "Mine", enabled: true, schedule: "0 1 * * *", prompt: "ours" };
    put("cron/jobs.json", JSON.stringify([own]));
    install("software-team");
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

  describe.each([
    ["a new home", () => undefined],
    ["a home with its own agent, job, hook and folders", () => {
      put("org/engineering/own.yaml", "name: own\npersona: ours\n");
      put("config.yaml", `${CONFIG}hooks:\n- name: mine\n  event: todo.created\n  action: { command: { run: "true" } }\n`);
      fs.chmodSync(at("config.yaml"), 0o600);
      put("cron/jobs.json", JSON.stringify([{ id: "mine", name: "Mine", enabled: true, schedule: "0 1 * * *", prompt: "ours" }]));
    }],
  ])("into %s, when the disk fills up", (_home, prepare) => {
    it.each(["writeFileSync", "mkdirSync", "openSync", "renameSync", "copyFileSync"] as const)("leaves the home as it was, whichever %s fails, and the next try adds the whole team", (method) => {
      let failures = 0;
      for (let nth = 1; ; nth += 1) {
        emptyHome();
        prepare();
        const mode = fs.statSync(at("config.yaml")).mode;
        const before = snapshot();
        const disk = failOn(method, nth);
        let error: unknown;
        try {
          install("software-team");
        } catch (thrown) {
          error = thrown;
        }
        const failed = disk.failed();
        vi.restoreAllMocks();
        if (!failed) break;
        failures += 1;
        expect(String(error), `${method} ${nth}`).toContain("ENOSPC");
        expect(snapshot(), `${method} ${nth}`).toEqual(before);
        expect(fs.statSync(at("config.yaml")).mode, `${method} ${nth}`).toBe(mode);
        expect(install("software-team").skipped.filter((entry) => entry !== "org/engineering/department.yaml"), `${method} ${nth}`).toEqual([]);
        expect(starterTeamsIn({ home, config: config(), hasTodos }).find((team) => team.id === "software-team")?.installed).toBe(true);
      }
      expect(failures).toBeGreaterThan(0);
    });
  });

  it("does not take out a file that somebody else made at the last moment", () => {
    const real = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((file, ...rest) => {
      if (String(file).endsWith("senior-developer.yaml")) fs.appendFileSync(file as string, "theirs");
      return real(file, ...rest);
    });
    expect(() => install("software-team")).toThrow(/EEXIST/);
    vi.restoreAllMocks();
    expect(snapshot()).toEqual({ "config.yaml": CONFIG, org: "(folder)", [path.join("org", "engineering")]: "(folder)", [path.join("org", "engineering", "senior-developer.yaml")]: "theirs" });
  });

  it.each(["codex", "no-such-engine"])("waits for an engine: with %s not installed it adds nothing", (engine) => {
    const missing = { ...config(), engines: { default: engine, claude: {}, codex: { bin: "/nowhere/codex" } } } as unknown as HundredfoldConfig;
    expect(() => installStarterTeam("software-team", { home, config: missing, hasTodos })).toThrow(TeamNeedsEngineError);
    expect(snapshot()).toEqual({ "config.yaml": CONFIG });
  });

  it.each(["", "nope", "../template", "software-team/../software-team", "/etc", "__proto__"])("refuses the id %j and writes nothing", (id) => {
    expect(() => install(id)).toThrow(UnknownStarterTeamError);
    expect(snapshot()).toEqual({ "config.yaml": CONFIG });
  });

  it("is not touched by the skill sync that runs at every start", () => {
    put("config.yaml", yaml.dump({ hundredfold: { version: "0.0.1" }, engines: { claude: {} }, portal: { portalName: "Atlas" } }));
    syncTemplateSkills({ instanceHome: home, templateDir: TEMPLATE, packageVersion: "0.0.1" });
    install("software-team");
    put("skills/software-team/SKILL.md", "edited by the user");
    syncTemplateSkills({ instanceHome: home, templateDir: TEMPLATE, packageVersion: "0.0.2" });
    expect(read("skills", "software-team", "SKILL.md")).toBe("edited by the user");
  });
});

describe("the board hook", () => {
  it("is added switched on to a home that has no such department", () => {
    expect(install("software-team").hooks).toEqual(allHooks(true));
    const [firstLook, cleanUp] = runnableHooks({ hooks: hooks() }).map(({ hook }) => hook);
    expect(firstLook).toMatchObject({
      name: HOOKS[0],
      event: "todo.status_changed",
      match: { to: "in_review", department: "engineering", reviewAddressee: "operator" },
      action: { spawn: { employee: "release-engineer", prompt: expect.stringContaining("{{todo.id}}") } },
    });
    expect(cleanUp).toMatchObject({ name: HOOKS[1], match: { to: "done", department: "engineering", level: "top" }, action: { spawn: { employee: "release-engineer" } } });
    expect(hooks().some((hook) => hook.enabled === false)).toBe(false);
  });

  it("says before the choice what starts by itself, what it costs and what may be merged, whether the hooks are on or off", () => {
    const says = (note: string | null | undefined) => [/ready for you/, /Todo is done/, /uses your AI account/, /merge and close Todos/, /only with your label auto-merge/].every((part) => part.test(note ?? ""));
    expect(says(offer().hookNote)).toBe(true);
    onTheBoard = ["engineering"];
    expect(offer().hookNote).toContain("switched off");
    expect(says(offer().hookNote)).toBe(true);
  });

  it.each([
    ["the department's folder", () => put("org/engineering/department.yaml", "name: engineering\n")],
    ["an agent in the department, filed elsewhere", () => put("org/web/own.yaml", "name: own\ndepartment: engineering\npersona: ours\n")],
    ["an agent in a folder of that name further down", () => put("org/web/engineering/own.yaml", "name: own\npersona: ours\n")],
    ["Todos in the department and no folder", () => { onTheBoard = ["engineering"]; }],
    ["its own agent of the name the hook starts", () => put("org/web/release.yaml", "name: release-engineer\npersona: ours\n")],
  ])("is added switched off to a home that has %s", (_what, prepare) => {
    prepare();
    expect(offer()).toMatchObject({ installed: false, hookNote: expect.stringContaining("added switched off") });
    expect(install("software-team").hooks).toEqual(allHooks(false));
    expect(hooks()).toMatchObject(allHooks(false));
  });

  it("goes at the end of the hooks, with every comment, reference, date and other setting as it was", () => {
    const own = `${CONFIG}\nhooks:\n  # tells me\n  - name: mine # keep\n    event: todo.created\n    action: { command: { run: "true" } }\n\n# last\nmodels:\n  version: 2023-06-01\n`;
    put("config.yaml", own);
    install("software-team");
    const kept = read("config.yaml");
    for (const line of own.split("\n").filter(Boolean)) expect(kept).toContain(line);
    expect(hooks().map((hook) => hook.name)).toEqual(["mine", ...HOOKS]);
  });

  it.each(["hooks:\n", "hooks: []\n", ""])("starts the list when config.yaml has %j", (block) => {
    put("config.yaml", CONFIG + block);
    install("software-team");
    expect(hooks().map((hook) => hook.name)).toEqual(HOOKS);
  });

  it.each([
    ["a hook that is commented out, last in the file", "hooks:\n  # - name: tell-me\n  #   event: todo.created\n"],
    ["the same above another key", "hooks:\n  # - name: tell-me\n\n  # - name: later\nmodels:\n  # why\n  a: 1\n"],
    ["a comment after an empty list", "hooks: [] # my hooks\n"],
    ["comments on and under an empty key", "# above\nhooks: # mine\n  # - name: tell-me\n\n# models\nmodels: { a: 1 } # last\n"],
  ])("keeps %s", (_, block) => {
    for (const text of [CONFIG + block, (CONFIG + block).replaceAll("\n", "\r\n")]) {
      put("config.yaml", text);
      fs.rmSync(path.join(home, "org"), { recursive: true, force: true });
      install("software-team");
      const kept = read("config.yaml");
      expect(kept.match(/#.*/g)).toEqual(text.match(/#.*/g));
      expect(kept.replaceAll("\r\n", "").includes("\n")).toBe(!text.includes("\r\n"));
      expect(hooks().map((hook) => hook.name)).toEqual(HOOKS);
    }
  });

  it("writes through a symlinked config.yaml, which stays one, and leaves the file to its owner alone", () => {
    const real = path.join(home, "kept-elsewhere.yaml");
    fs.writeFileSync(real, CONFIG);
    fs.chmodSync(real, 0o644);
    fs.rmSync(path.join(home, "config.yaml"));
    fs.symlinkSync(real, path.join(home, "config.yaml"));
    install("software-team");
    expect(fs.lstatSync(path.join(home, "config.yaml")).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(real, "utf-8")).toContain(HOOKS[0]);
    expectPosixMode(real, 0o600);
  });

  it("leaves another key that shares the hooks saying what it said", () => {
    put("config.yaml", `${CONFIG}hooks: &all [{ name: a }]\nnavigation: *all\n`);
    install("software-team");
    expect(hooks().map((hook) => hook.name)).toEqual(["a", ...HOOKS]);
    expect((yaml.load(read("config.yaml")) as { navigation: unknown }).navigation).toEqual([{ name: "a" }]);
  });

  it("leaves a hook of the same name as it is, even one that does not work", () => {
    put("config.yaml", `${CONFIG}hooks:\n  - name: ${HOOKS[0]}\n    enabled: false\n`);
    const { skipped, hooks: added } = install("software-team");
    expect(skipped).toEqual([`board hook ${HOOKS[0]}`]);
    expect(added).toEqual([{ name: HOOKS[1], enabled: true }]);
    expect(hooks()[0]).toEqual({ name: HOOKS[0], enabled: false });
  });

  it("comes back switched off when it was deleted and the team is added again", () => {
    install("software-team");
    put("config.yaml", CONFIG);
    expect(install("software-team").hooks).toEqual(allHooks(false));
  });

  it.each([
    ["hooks: { a: 1 }\n", /hooks in config\.yaml is not a list/],
    // The config writer has no place for this comment, so nothing is written.
    ["hooks: [\n  # none yet\n]\n", /without changing something else/],
  ])("adds nothing at all when config.yaml has %j", (block, reason) => {
    put("config.yaml", CONFIG + block);
    const before = snapshot();
    expect(() => install("software-team")).toThrow(reason);
    expect(snapshot()).toEqual(before);
  });
});

describe("a file that something else saves during the install", () => {
  /** Save `file` the moment the install has written its draft of it, as a running gateway might. */
  function savedMeanwhile(file: string, text: string): void {
    const real = fs.writeFileSync;
    const open = fs.openSync;
    let draft: number | undefined;
    vi.spyOn(fs, "openSync").mockImplementation((name, ...rest) => {
      const descriptor = open(name, ...rest);
      if (String(name).startsWith(`${at(file)}.tmp-`)) draft = descriptor;
      return descriptor;
    });
    vi.spyOn(fs, "writeFileSync").mockImplementation(((target: number | string, ...rest: [string]) => {
      real(target, ...rest);
      if (target === draft) real(at(file), text);
    }) as never);
  }

  it.each([["config.yaml", `${CONFIG}portal: { portalName: Theirs }\n`], ["cron/jobs.json", '[{ "id": "theirs" }]']])("keeps their %s and takes the team back out", (file, theirs) => {
    put("cron/jobs.json", "[]");
    const before = snapshot();
    savedMeanwhile(file, theirs);
    expect(() => install("software-team")).toThrow(/was changed by something else/);
    vi.restoreAllMocks();
    expect(snapshot()).toEqual({ ...before, [path.normalize(file)]: theirs });
  });

  it("does not undo an edit made after its own", () => {
    put("cron/jobs.json", "[]");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === at("config.yaml")) {
        fs.writeFileSync(at("cron", "jobs.json"), '[{ "id": "theirs" }]');
        throw new Error("EACCES");
      }
      rename(from, to);
    });
    expect(() => install("software-team")).toThrow("EACCES");
    vi.restoreAllMocks();
    expect(snapshot()).toEqual({ "config.yaml": CONFIG, cron: "(folder)", [path.join("cron", "jobs.json")]: '[{ "id": "theirs" }]' });
  });
});

const offer = () => starterTeamsIn({ home, config: { ...config(), hooks: hooks() } as HundredfoldConfig, hasTodos })[0]!;

describe("closing Todos", () => {
  it("is granted to the agent the label is for, and to nobody else", () => {
    install("software-team");
    const granted = [...scanOrg(config()).values()].filter((agent) => agent.closeTodos).map((agent) => agent.name);
    expect(granted).toEqual(["release-engineer"]);
    expect(scanOrg(config()).get("release-engineer")!.persona).toContain("auto-merge");
  });
});

describe("starterTeamsIn", () => {
  it("works out from the roster whether a home has the team, and from its config whether the hook runs", () => {
    expect(offer()).toMatchObject({ installed: false, hookNote: expect.stringMatching(/^Two board hooks start.*uses your AI account/) });
    install("software-team");
    expect(offer()).toMatchObject({ installed: true, hookNote: expect.stringMatching(/^Two board hooks start/) });
    put("config.yaml", CONFIG);
    expect(offer()).toMatchObject({ installed: true, hookNote: null });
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

  it("is the same for each developer in the software team and the QA who reviews them", () => {
    install("software-team");
    for (const level of ["principal", "senior", "junior"]) expect(agent(`${level}-qa.yaml`).model, level).toBe(agent(`${level}-developer.yaml`).model);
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
