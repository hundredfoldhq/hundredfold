import { seedBoardWalk } from "../board-walk/seed.js";
import { describeJobSeed } from "../board-walk/job.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { execSync, spawn } from "node:child_process";
import yaml from "js-yaml";
import { isInstalled, resolveBin } from "../shared/resolve-bin.js";
import { enforceOwnerOnlyDirectory } from "../shared/owner-only.js";
import {
  HUNDREDFOLD_HOME,
  CONFIG_PATH,
  CRON_JOBS,
  CRON_RUNS,
  TMP_DIR,
  TEMPLATE_DIR,
  LOGS_DIR,
  DOCS_DIR,
  SKILLS_DIR,
  ORG_DIR,
  CLAUDE_SKILLS_DIR,
  AGENTS_SKILLS_DIR,
} from "../shared/paths.js";
import { initDb } from "../shared/db.js";
import { getPackageVersion } from "../shared/version.js";
import { defaultSetupEngine, engineSignedIn, replaceMissingEngine, reportEngines, retargetStockAgent } from "./setup-engines.js";
import { deriveTodoIdPrefix } from "../work-items/id.js";
import {
  deriveTemplateMaterializationInputs,
  materializeTemplateBytes,
  materializeTemplateContent,
  type TemplateMaterializationInputs,
} from "../shared/template-materialization.js";
import { LEGACY_PORTAL_NAME, PRODUCT_NAME } from "../shared/brand.js";
import { settleGatewayPort } from "./setup-port.js";
import { addTeam, askForTeam, teamOptionProblem } from "./setup-team.js";
import type { StarterTeamId } from "../teams/starter-teams.js";
import { NAMES } from "../shared/codename.js";
import { WORK_GRANTS_SKILL } from "../work-grants/skill.js";

const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

function ok(msg: string) {
  console.log(`  ${GREEN}[ok]${RESET} ${msg}`);
}

function warn(msg: string) {
  console.log(`  ${YELLOW}[warn]${RESET} ${msg}`);
}

function info(msg: string) {
  console.log(`  ${DIM}${msg}${RESET}`);
}

function prompt(question: string, defaultValue?: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const suffix = defaultValue ? ` ${DIM}(${defaultValue})${RESET}` : "";
  return new Promise((resolve) => {
    rl.question(`  ${question}${suffix}: `, (answer) => {
      resolve(answer.trim() || defaultValue || "");
      rl.close();
    });
    rl.on("close", () => resolve(defaultValue || ""));
  });
}

function whichBin(name: string): string | null {
  // Match the runtime's resolution (PATH + common bin dirs like ~/.local/bin),
  // not just PATH, so setup doesn't warn about an engine the gateway can find.
  return isInstalled(name) ? resolveBin(name) : null;
}

function runVersion(bin: string): string | null {
  try {
    return execSync(`"${bin}" --version`, { encoding: "utf-8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function ensureDir(dir: string): boolean {
  if (fs.existsSync(dir)) return false;
  fs.mkdirSync(dir, { recursive: true });
  return true;
}

function ensureFile(filePath: string, content: string, mode?: number): boolean {
  if (fs.existsSync(filePath)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: "utf-8", mode });
  return true;
}

/**
 * Recursively copy template directory contents into dest, skipping files that already exist.
 * Applies template placeholder replacements to .md and .yaml files.
 * Returns list of created file paths.
 */
function copyTemplateDir(
  srcDir: string,
  destDir: string,
  materialization?: TemplateMaterializationInputs,
  /** A top-level entry not to copy. */
  leftOut?: string,
): string[] {
  const created: string[] = [];
  if (!fs.existsSync(srcDir)) return created;

  fs.mkdirSync(destDir, { recursive: true });

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries.filter((each) => each.name !== leftOut)) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      created.push(...copyTemplateDir(srcPath, destPath, materialization));
    } else if (entry.name === ".gitkeep") {
      // skip .gitkeep — directory already created
      continue;
    } else if (!fs.existsSync(destPath)) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      if (materialization) {
        const content = fs.readFileSync(srcPath);
        fs.writeFileSync(destPath, materializeTemplateBytes(srcPath, content, materialization));
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
      created.push(destPath);
    }
  }
  return created;
}

/**
 * Detect project context by scanning ~/Projects/ for common project indicators
 * and suggest relevant skills the user might want to install.
 */
function detectProjectContext(portalSlug: string): void {
  const projectsDir = path.join(os.homedir(), "Projects");
  if (!fs.existsSync(projectsDir)) return;

  const indicators: { check: (dir: string) => boolean; query: string; label: string }[] = [
    {
      check: (dir) => {
        try {
          return fs.readdirSync(dir).some((e) => e.endsWith(".xcodeproj"));
        } catch { return false; }
      },
      query: "ios swift xcode",
      label: "iOS",
    },
    {
      check: (dir) => fs.existsSync(path.join(dir, "Package.swift")),
      query: "ios swift xcode",
      label: "iOS/Swift",
    },
    {
      check: (dir) => fs.existsSync(path.join(dir, "Dockerfile")),
      query: "docker container",
      label: "Docker",
    },
    {
      check: (dir) => fs.existsSync(path.join(dir, ".github", "workflows")),
      query: "github actions ci",
      label: "GitHub Actions",
    },
    {
      check: (dir) => {
        try {
          return fs.readdirSync(dir).some((e) => e.startsWith("playwright.config"));
        } catch { return false; }
      },
      query: "playwright testing",
      label: "Playwright",
    },
    {
      check: (dir) => {
        const pkgPath = path.join(dir, "package.json");
        if (!fs.existsSync(pkgPath)) return false;
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
          const deps = { ...pkg.dependencies, ...pkg.devDependencies };
          return deps != null && ("react" in deps || "next" in deps);
        } catch { return false; }
      },
      query: "react nextjs",
      label: "React",
    },
  ];

  const detected = new Map<string, string>(); // label → query

  try {
    const topLevel = fs.readdirSync(projectsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory());

    const projectDirs: string[] = [];
    for (const dir of topLevel) {
      const dirPath = path.join(projectsDir, dir.name);
      projectDirs.push(dirPath);
      // One level deeper for org-style folders (e.g. ~/Projects/Personal/foo)
      try {
        const subDirs = fs.readdirSync(dirPath, { withFileTypes: true })
          .filter((e) => e.isDirectory());
        for (const sub of subDirs) {
          projectDirs.push(path.join(dirPath, sub.name));
        }
      } catch {
        // ignore permission errors
      }
    }

    for (const projDir of projectDirs) {
      for (const ind of indicators) {
        if (detected.has(ind.label)) continue;
        if (ind.check(projDir)) {
          detected.set(ind.label, ind.query);
        }
      }
    }
  } catch {
    return;
  }

  if (detected.size > 0) {
    console.log("");
    for (const [label, query] of detected) {
      console.log(`  💡 Detected ${label} projects. Run ${DIM}${portalSlug} skills find ${query}${RESET} to discover relevant skills.`);
    }
  }
}

const DEFAULT_CONFIG = `${NAMES.codename}:
  version: "${getPackageVersion()}"${NAMES.renamed ? `\n  mcpServerName: ${NAMES.codename}` : ""}

gateway:
  port: 7777
  host: "127.0.0.1"
  authRequired: true
  notesEnabled: false
engines:
  default: claude
  claude:
    bin: claude
    model: opus
    effortLevel: high
  codex:
    bin: codex
    model: gpt-5.5
  grok:
    bin: grok
    model: grok-build
  hermes:
    bin: hermes
    model: openai-codex:gpt-5.5
# Model + capability registry — single source of truth for the UI selectors.
# Add a model here (id + label + capability flags); no code change needed.
# effortLevels gate the effort picker (empty = no effort support). Omit the block
# to synthesize a minimal registry from engines.<name>.model.
models:
  claude:
    default: opus
    effortMechanism: claude-flag
    models:
      - { id: opus, label: "Opus (Latest)", supportsEffort: true, effortLevels: [low, medium, high, xhigh, max] }
      - { id: sonnet, label: "Sonnet (Latest)", supportsEffort: true, effortLevels: [low, medium, high, xhigh, max] }
      - { id: fable, label: "Fable (Latest)", supportsEffort: true, effortLevels: [low, medium, high, xhigh, max] }
  codex:
    default: gpt-5.5
    effortMechanism: codex-config
    models:
      - { id: gpt-5.5, label: "GPT-5.5 Codex", supportsEffort: true, effortLevels: [low, medium, high, xhigh], contextWindow: 258400 }
  grok:
    default: grok-build
    effortMechanism: grok-flag
    models:
      - { id: grok-build, label: "Grok Build", supportsEffort: true, effortLevels: [low, medium, high, xhigh, max], contextWindow: 256000 }
      - { id: grok-composer-2.5-fast, label: "Grok Composer 2.5 Fast", supportsEffort: true, effortLevels: [low, medium, high, xhigh, max], contextWindow: 256000 }
  antigravity:
    default: "Gemini 3.5 Flash (Medium)"
    effortMechanism: none
    models:
      - { id: "Gemini 3.5 Flash (Medium)", label: "Gemini 3.5 Flash Medium", supportsEffort: false, effortLevels: [], contextWindow: 1000000 }
      - { id: "Gemini 3.5 Flash (High)", label: "Gemini 3.5 Flash High", supportsEffort: false, effortLevels: [], contextWindow: 1000000 }
      - { id: "Gemini 3.5 Flash (Low)", label: "Gemini 3.5 Flash Low", supportsEffort: false, effortLevels: [], contextWindow: 1000000 }
      - { id: "Gemini 3.1 Pro (High)", label: "Gemini 3.1 Pro High", supportsEffort: false, effortLevels: [], contextWindow: 1000000 }
      - { id: "Gemini 3.1 Pro (Low)", label: "Gemini 3.1 Pro Low", supportsEffort: false, effortLevels: [], contextWindow: 1000000 }
      - { id: "Claude Sonnet 4.6 (Thinking)", label: "Claude Sonnet 4.6 Thinking", supportsEffort: false, effortLevels: [], contextWindow: 200000 }
      - { id: "Claude Opus 4.6 (Thinking)", label: "Claude Opus 4.6 Thinking", supportsEffort: false, effortLevels: [], contextWindow: 200000 }
      - { id: "GPT-OSS 120B (Medium)", label: "GPT-OSS 120B Medium", supportsEffort: false, effortLevels: [], contextWindow: 131072 }
connectors: {}
portal:
  companyName: "${PRODUCT_NAME}"

# ── Optional blocks (uncomment to customize) ──────────────────────────────
# MCP servers give agents browser, search, fetch, and messaging tools.
# mcp:
#   browser: { enabled: true, provider: playwright }
#   search:  { enabled: false, provider: brave }   # set true + add BRAVE_API_KEY
#   fetch:   { enabled: true }
#   gateway: { enabled: true }                      # hundredfold company toolset: agents get typed
#                                                   # org/session/delegation tools via MCP instead
#                                                   # of curl recipes. On by default; false =
#                                                   # kill switch. Per-engine opt-out available:
#                                                   # gateway: { enabled: true, engines: { grok: false } }
# Spend caps per agent — USD for the whole calendar month, not per session. At or
# above it the gateway blocks that agent's turns. Unlisted agents run uncapped.
# budgets:
#   employees:
#     a-lead: 25.00
# Compact a long session before its next turn. Both triggers are on by default for Claude: once its context
# reaches maxContextTokens (400000), and once its prompt cache has gone cold (idle cacheWindowSeconds, 1 h, with
# at least minContextTokens). enabled: false turns both off; for opencode (server mode only) enabled: true turns
# them on. Set cacheWindowSeconds: 300 on an API key's 5 min cache.
# engines:
#   claude:
#     autoCompact: { enabled: true, cacheWindowSeconds: 3600, minContextTokens: 100000, maxContextTokens: 400000 }
#   opencode:
#     autoCompact: { enabled: true, maxContextTokens: 300000 }
# The calendar is in the app by default, and each person turns on their own. This takes it out for everyone.
# calendar: { enabled: false }
# Alerts. Failed cron jobs go to cron.alert*. LLM-free operator alerts (usage limits, a dead
# Claude login) go to notifications.*, else cron.alert*, else a single-user Telegram allowlist.
# cron: { alertConnector: slack, alertChannel: "#alerts" }
# notifications: { connector: telegram, channel: "123456789" }   # chat id / channel id / #channel
# Silence one kind of alert, leaving the rest: fallback, paused, stopped, resumed, claudeAuth, remoteHost, mcpAttach, registryFault, calendar.
# notifications: { connector: telegram, channel: "123456789", events: { fallback: false } }

logging:
  file: true
  stdout: true
  level: info
`;

function defaultClaudeMd(portalName: string) {
  return `# ${portalName} AI Gateway

This is the ${portalName} home directory (~/.hundredfold).
${portalName} orchestrates Claude Code and Codex as AI engines.
`;
}

function defaultAgentsMd(portalName: string) {
  return `# ${portalName} Agents

Agents are configured as YAML files in the org/ directory.
`;
}

export async function runSetup(opts?: { force?: boolean; port?: number; team?: string }): Promise<void> {
  // Before anything else: a mistyped team must not cost anyone the home that --force deletes.
  const teamProblem = opts?.team === undefined ? null : teamOptionProblem(opts.team);
  if (teamProblem) {
    console.error(teamProblem);
    process.exitCode = 1;
    return;
  }

  console.log(`\n${PRODUCT_NAME} Setup\n`);

  if (opts?.force && fs.existsSync(HUNDREDFOLD_HOME)) {
    console.log(`  ${YELLOW}[force]${RESET} Removing ${HUNDREDFOLD_HOME}...`);
    fs.rmSync(HUNDREDFOLD_HOME, { recursive: true, force: true });
    console.log(`  ${GREEN}[ok]${RESET} Removed ${HUNDREDFOLD_HOME}\n`);
  }

  // 1. Check Node.js version
  const nodeVersion = parseInt(process.versions.node.split(".")[0], 10);
  if (nodeVersion >= 22) {
    ok(`Node.js v${process.versions.node}`);
  } else {
    warn(`Node.js v${process.versions.node} -- v22+ recommended`);
  }

  // 2. Look for engine CLIs. Without one the gateway starts but cannot run a session.
  const engines = await reportEngines({ whichBin, version: runVersion, signedIn: engineSignedIn }, { ok, warn, info });

  // 5. Interactive setup (only when stdin is a TTY and config doesn't exist yet)
  const isFreshSetup = !fs.existsSync(CONFIG_PATH);
  const isInteractive = process.stdin.isTTY && isFreshSetup;

  // Derive default COO name from instance name if set, otherwise the product name
  const instanceName = process.env.HUNDREDFOLD_INSTANCE;
  const setupName = process.env.HUNDREDFOLD_SETUP_NAME?.trim();
  const instanceLabel = instanceName?.replace(/^hundredfold-/, "");
  const defaultName = setupName || (instanceLabel
    ? instanceLabel.charAt(0).toUpperCase() + instanceLabel.slice(1)
    : PRODUCT_NAME);

  let chosenName = defaultName;
  let chosenCompanyName = defaultName;
  // Also what an unattended setup gets, so a home never starts on an engine that is not there.
  let chosenEngine = defaultSetupEngine(engines);
  let chosenTeam = opts?.team as StarterTeamId | undefined;

  if (isInteractive) {
    console.log("");
    while (true) {
      chosenCompanyName = await prompt("What is your company called?", defaultName);
      try {
        const prefix = deriveTodoIdPrefix(chosenCompanyName);
        info(`Todo IDs will start at ${prefix}-1`);
        break;
      } catch (error) {
        warn(error instanceof Error ? error.message : "Enter a company name with at least three Latin letters");
      }
    }
    chosenName = await prompt("What should your AI assistant be called?", defaultName);

    if (engines.length > 1) {
      const answer = await prompt(`Preferred engine? (${engines.join("/")})`, chosenEngine);
      chosenEngine = engines.find((name) => name === answer) ?? chosenEngine;
    } else if (engines.length === 1) {
      ok(`Using ${chosenEngine} as default engine (only engine installed)`);
    }

    chosenTeam ??= await askForTeam(prompt, { ok, warn, info });
  }

  // 6. Create ~/.hundredfold directory structure
  console.log("");
  const created: string[] = [];

  if (ensureDir(HUNDREDFOLD_HOME)) created.push(HUNDREDFOLD_HOME);

  // Restrict the instance to this user before anything sensitive is written into
  // it. Done once on the directory, with inheritance, so every file created later
  // is covered: on Windows there are no mode bits to set per file, and a home
  // that inherits a broad ACE from the profile would expose the gateway token,
  // connector secrets and the whole session database to those principals.
  if (enforceOwnerOnlyDirectory(HUNDREDFOLD_HOME)) {
    ok(`Restricted ${HUNDREDFOLD_HOME} to ${process.platform === "win32" ? "your account" : "owner-only (0700)"}`);
  } else {
    warn(`Could not restrict permissions on ${HUNDREDFOLD_HOME}; check who can read it before adding credentials`);
  }

  // Copy or create config files.
  // DEFAULT_CONFIG (above) is the canonical default. `template/config.yaml` is an
  // optional override the installer prefers if present (none ships by default).
  const templateConfig = path.join(TEMPLATE_DIR, "config.yaml");
  const templateClaude = path.join(TEMPLATE_DIR, "CLAUDE.md");

  if (!fs.existsSync(CONFIG_PATH)) {
    let source = fs.existsSync(templateConfig)
      ? fs.readFileSync(templateConfig, "utf-8")
      : DEFAULT_CONFIG;
    // Stamp the current package version into the config
    source = source.replace(/version:\s*"[^"]*"/, `version: "${getPackageVersion()}"`);
    // Apply interactive choices
    source = source.replace(/default:\s*claude/, `default: ${chosenEngine}`);
    const companyLine = `  companyName: ${JSON.stringify(chosenCompanyName)}`;
    if (/^\s*companyName:/m.test(source)) {
      source = source.replace(/^\s*companyName:.*$/m, companyLine);
    } else if (/portal:\s*\{\}/.test(source)) {
      source = source.replace(/portal:\s*\{\}/, `portal:\n${companyLine}`);
    } else if (/^portal:\s*$/m.test(source)) {
      source = source.replace(/^portal:\s*$/m, `portal:\n${companyLine}`);
    } else {
      source += `\nportal:\n${companyLine}\n`;
    }
    if (chosenName !== LEGACY_PORTAL_NAME) {
      const portalNameLine = `  portalName: ${JSON.stringify(chosenName)}`;
      if (/^\s*portalName:/m.test(source)) source = source.replace(/^\s*portalName:.*$/m, portalNameLine);
      else source = source.replace(/^portal:\s*$/m, `portal:\n${portalNameLine}`);
    }
    // Owner-only from the start, as every save leaves it: connector tokens go in it.
    ensureFile(CONFIG_PATH, source, 0o600);
    created.push(CONFIG_PATH);
  }
  await settleGatewayPort(opts?.port, { fresh: isFreshSetup, report: { ok, warn, info } });

  // Read portal name from config for template replacements
  const selectedConfig = (() => {
    try {
      return yaml.load(fs.readFileSync(CONFIG_PATH, "utf-8")) as { portal?: { portalName?: string } };
    } catch { return {}; }
  })();
  const templateMaterialization = deriveTemplateMaterializationInputs(selectedConfig);
  const { portalName, portalSlug } = templateMaterialization;

  const claudeMdPath = path.join(HUNDREDFOLD_HOME, "CLAUDE.md");
  if (!fs.existsSync(claudeMdPath)) {
    let source = fs.existsSync(templateClaude)
      ? fs.readFileSync(templateClaude, "utf-8")
      : defaultClaudeMd(portalName);
    source = materializeTemplateContent(claudeMdPath, source, templateMaterialization);
    ensureFile(claudeMdPath, source);
    created.push(claudeMdPath);
  }

  // AGENTS.md is a symlink to CLAUDE.md: one canonical operating manual, zero
  // drift. claude reads CLAUDE.md, codex/agy read AGENTS.md → same content.
  // Fall back to a real copy where symlinks aren't available (e.g. Windows
  // without privilege). lstatSync (not existsSync) so a pre-existing symlink
  // is treated as present and not clobbered.
  const agentsMdPath = path.join(HUNDREDFOLD_HOME, "AGENTS.md");
  let agentsExists = false;
  try { fs.lstatSync(agentsMdPath); agentsExists = true; } catch { /* missing */ }
  if (!agentsExists) {
    try {
      fs.symlinkSync("CLAUDE.md", agentsMdPath); // relative target → portable within ~/.hundredfold
    } catch {
      // Symlinks unavailable: copy the CANONICAL manual (CLAUDE.md) so the
      // fallback always matches what claude reads.
      const source = fs.existsSync(claudeMdPath)
        ? fs.readFileSync(claudeMdPath, "utf-8")
        : defaultAgentsMd(portalName);
      ensureFile(agentsMdPath, source);
    }
    created.push(agentsMdPath);
  }

  // 6. Initialize SQLite database
  try {
    initDb();
    ok("Sessions database initialized");
  } catch (err) {
    warn(`Failed to initialize sessions database: ${err}`);
  }

  // 7. Create cron/jobs.json
  if (ensureFile(CRON_JOBS, "[]")) created.push(CRON_JOBS);

  // 8. Create cron/runs/
  if (ensureDir(CRON_RUNS)) created.push(CRON_RUNS);

  // 9. Create connectors/
  const connectorsDir = path.join(HUNDREDFOLD_HOME, "connectors");
  if (ensureDir(connectorsDir)) created.push(connectorsDir);

  // 10. Create knowledge/
  const knowledgeDir = path.join(HUNDREDFOLD_HOME, "knowledge");
  if (ensureDir(knowledgeDir)) created.push(knowledgeDir);

  // 11. Create tmp/
  if (ensureDir(TMP_DIR)) created.push(TMP_DIR);

  // Other standard dirs
  if (ensureDir(LOGS_DIR)) created.push(LOGS_DIR);

  // Copy template contents for docs, skills, org, and scripts (skips existing files)
  created.push(...copyTemplateDir(path.join(TEMPLATE_DIR, "docs"), DOCS_DIR, templateMaterialization));
  // A switched-off feature's skill is left out: the gateway adds it when the feature is switched on.
  created.push(...copyTemplateDir(path.join(TEMPLATE_DIR, "skills"), SKILLS_DIR, templateMaterialization, WORK_GRANTS_SKILL));
  const seededAgents = copyTemplateDir(path.join(TEMPLATE_DIR, "org"), ORG_DIR, templateMaterialization);
  created.push(...seededAgents);
  if (isFreshSetup) {
    for (const file of seededAgents.filter((f) => f.endsWith(".yaml"))) {
      fs.writeFileSync(file, retargetStockAgent(fs.readFileSync(file, "utf-8"), chosenEngine));
    }
  } else {
    const starter = path.join("general", "assistant.yaml");
    const shippedAgent = fs.readFileSync(path.join(TEMPLATE_DIR, "org", starter), "utf-8");
    replaceMissingEngine({ configPath: CONFIG_PATH, agentPath: path.join(ORG_DIR, starter), shippedAgent }, engines, { ok, warn, info });
  }
  created.push(...copyTemplateDir(path.join(TEMPLATE_DIR, "scripts"), path.join(HUNDREDFOLD_HOME, "scripts"), templateMaterialization));
  // The board walk's rules file: seeded only when missing, so a re-run of
  // setup (and every upgrade) leaves the operator's wording alone. Its
  // schedule, the `board-walk` cron job, is added to jobs.json once.
  const boardWalkSeed = seedBoardWalk();
  if (boardWalkSeed.seeded) created.push(path.join(HUNDREDFOLD_HOME, "board-walk.md"));
  if (boardWalkSeed.error) warn(`Could not seed board-walk.md: ${boardWalkSeed.error}`);
  // What happened to its cron job, in the boot log's words: added, keys moved
  // out of board-walk.md, a deleted job, keys no longer read, or why not.
  if (boardWalkSeed.job) {
    for (const line of describeJobSeed(boardWalkSeed.job)) (boardWalkSeed.job.error && line.startsWith("could not") ? warn : info)(`Board walk: ${line}`);
  }

  // Copy skills.json manifest
  const templateSkillsJson = path.join(TEMPLATE_DIR, "skills.json");
  const destSkillsJson = path.join(HUNDREDFOLD_HOME, "skills.json");
  if (fs.existsSync(templateSkillsJson) && !fs.existsSync(destSkillsJson)) {
    fs.copyFileSync(templateSkillsJson, destSkillsJson);
    created.push(destSkillsJson);
  }

  // Ensure dirs exist even if template had nothing to copy
  ensureDir(DOCS_DIR);
  ensureDir(SKILLS_DIR);
  ensureDir(ORG_DIR);

  // After the stock files, so a team never takes the place of one, and before the links below, so its skills get theirs.
  const teamAdded = chosenTeam ? addTeam(chosenTeam, { ok, warn, info }) : true;

  // Create .claude/skills/ and .agents/skills/ with symlinks to skills/
  ensureDir(CLAUDE_SKILLS_DIR);
  ensureDir(AGENTS_SKILLS_DIR);

  if (fs.existsSync(SKILLS_DIR)) {
    const skillDirs = fs.readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    for (const name of skillDirs) {
      const relTarget = path.join("..", "..", "skills", name);
      for (const targetDir of [CLAUDE_SKILLS_DIR, AGENTS_SKILLS_DIR]) {
        const linkPath = path.join(targetDir, name);
        if (!fs.existsSync(linkPath)) {
          try {
            fs.symlinkSync(relTarget, linkPath);
          } catch {
            // ignore — may fail on some platforms
          }
        }
      }
    }
  }

  // Create .claude/settings.local.json for engine permissions
  const settingsPath = path.join(HUNDREDFOLD_HOME, ".claude", "settings.local.json");
  if (ensureFile(settingsPath, JSON.stringify({
    permissions: {
      allow: [
        "Bash(npm:*)", "Bash(pnpm:*)", "Bash(node:*)", "Bash(hundredfold:*)",
        "Bash(curl:*)", "Bash(cat:*)", "Bash(ls:*)", "Bash(mkdir:*)",
        "Bash(cp:*)", "Bash(mv:*)", "Bash(rm:*)", "Bash(git:*)",
        "Read", "Write", "Edit", "Glob", "Grep",
      ],
    },
  }, null, 2) + "\n")) {
    created.push(settingsPath);
  }

  // Pre-cache skills CLI for instant searches later. Best-effort: npx may be
  // missing, and on Windows npx.cmd needs a shell (args here are constants).
  try {
    const precache = spawn('npx', ['skills', '--version'], {
      stdio: 'ignore',
      detached: true,
      shell: process.platform === 'win32',
    });
    precache.on('error', () => {}); // never crash setup if npx is unavailable
    precache.unref();
  } catch {
    // ignore
  }

  // Detect project context and suggest relevant skills
  detectProjectContext(portalSlug);

  // 12. Print summary
  console.log("");
  if (created.length === 0) {
    ok(chosenTeam ? "Everything else was already set up" : "Everything already set up -- nothing to do");
  } else {
    ok(`Created ${created.length} item(s):`);
    for (const item of created) {
      info(item);
    }
  }

  if (!teamAdded) {
    process.exitCode = 1;
    console.log(`\n${YELLOW}Set up, but without the team.${RESET} Run ${DIM}hundredfold setup --team ${chosenTeam}${RESET} again once the problem above is fixed.\n`);
    return;
  }
  console.log(`\n${GREEN}Setup complete.${RESET} Run ${DIM}hundredfold start${RESET} to launch the gateway.\n`);
}
