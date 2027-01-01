import fs from "node:fs";
import path from "node:path";
import type { Employee, HundredfoldConfig, OrgHierarchy, OrgNode } from "../shared/types.js";
import { HUNDREDFOLD_HOME, ORG_DIR, CRON_JOBS, DOCS_DIR } from "../shared/paths.js";
import { engineAvailable, isKnownEngine } from "../shared/models.js";
import { gatewayBaseUrl } from "../gateway/gateway-info.js";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER } from "../mcp/identity.js";
import { hasControlBytes } from "../shared/sanitize.js";
import {
  buildRosterUnavailableSection,
  buildScopedRosterSection,
  buildScopedRosterSummary,
} from "./context/roster.js";
import { departmentScopeSections, withDepartmentScope } from "./context/department-scope.js";
import { memorySections } from "../memory/instructions.js";
import { withoutPrivateDepartments } from "./context/private-departments.js";
import { LEGACY_PORTAL_NAME } from "../shared/brand.js";
import { initDb } from "../shared/db.js";
import { personalEmployeeBrief } from "../calendar/privacy/notice.js";
import { workGrantsBackend, workGrantsHostKey } from "../work-grants/config.js";
import { HEAVY_WORK_LINE } from "../work-grants/skill.js";

/**
 * Token budget strategy:
 *
 * Sections are split into three tiers that are assembled in order.
 * If the accumulated prompt exceeds the configurable budget (default 100K chars),
 * lower-tier sections are progressively summarized. Oversized essential
 * sections are then compacted before summarized orientation is omitted, and
 * the configured hard cap is applied deterministically as a final fallback.
 *
 *   ESSENTIAL  – identity, session, config                (always included)
 *   STANDARD   – org summary, cron summary, connectors,
 *                API ref, evolution, language              (included when budget allows)
 *   OPTIONAL   – knowledge listing, environment scan,
 *                delegation protocol                       (trimmed first when over budget)
 *
 * Knowledge and docs files are NEVER inlined (only filenames are listed), except those
 * context.alwaysInclude names, inlined as ESSENTIAL sections; the rest are read on demand.
 */

const DEFAULT_MAX_CONTEXT_CHARS = 100_000;
// ── Tier enum for progressive trimming ────────────────────────
const enum Tier {
  ESSENTIAL = 0,
  STANDARD = 1,
  OPTIONAL = 2,
}

interface Section {
  tier: Tier;
  marker: string; // leading text used to identify the section in trimContext
  content: string;
  summary: string; // compact fallback when budget is tight
  /** Kept whole until every OPTIONAL and STANDARD section has been summarized or dropped. */
  required?: boolean;
  /** Summarized ahead of every other section: what it gives up can be asked for again. */
  yieldsFirst?: boolean;
}

/**
 * `talk` is for stored rows: sessions the retired voice assistant opened keep that source, and
 * they resume through the ordinary web lifecycle, as web chats.
 */
export function runtimeSessionSource(source: string): string {
  return source === "talk" ? "web" : source;
}

export interface PlatformContextSnapshot {
  schemaVersion: 1;
  gatewayBootId: string;
  hundredfoldSessionId: string;
  source: string;
  channel: string;
  thread: string;
  user: string;
  workingDirectory: string;
  gatewayBaseUrl: string;
  selectedEngine: string;
  resolvedModel: string;
  resolvedEffort: string;
  configuredDefaultEngine: string;
  configuredModels: Record<string, string>;
  logLevel: string;
  /** Set when the session's host has a work grant backend; absent otherwise, so an off feature changes nothing. */
  heavyWork?: true;
}

export interface BuildContextOptions {
  source: string;
  channel: string;
  thread?: string;
  user: string;
  employee?: Employee;
  connectors?: string[];
  config?: HundredfoldConfig;
  engine?: string;
  model?: string;
  effortLevel?: string;
  gatewayBootId?: string;
  sessionId?: string;
  portalName?: string;
  operatorName?: string;
  language?: string;
  channelName?: string;
  hierarchy?: OrgHierarchy;
  /** Why the roster is missing, when it is — rendered in place of the roster. */
  rosterUnavailable?: string;
  /** Whether the built-in Hundredfold MCP toolset is attached for context dieting. */
  hundredfoldMcpAttached?: boolean;
}

function implicitEngineModel(engine: string): string | undefined {
  if (engine === "antigravity") return "Gemini 3.5 Flash (Medium)";
  if (engine === "grok") return "grok-build";
  return undefined;
}

function engineConfig(config: HundredfoldConfig | undefined, engine: string): { model?: string; effortLevel?: string } {
  if (!config || !engine) return {};
  const configured = (config.engines as unknown as Record<string, { model?: string; effortLevel?: string } | undefined>)[engine];
  if (!configured) return {};
  return { ...configured, model: configured.model ?? implicitEngineModel(engine) };
}

function channelDisplay(opts: Pick<BuildContextOptions, "source" | "channel" | "channelName">): string {
  if (opts.channelName) return `#${opts.channelName} (${opts.channel})`;
  if (opts.source === "slack" && opts.channel.startsWith("D")) return `Direct Message (${opts.channel})`;
  return opts.channel;
}

export function buildPlatformContextSnapshot(opts: BuildContextOptions): PlatformContextSnapshot {
  const selectedEngine = opts.engine ?? opts.employee?.engine ?? opts.config?.engines.default ?? "";
  const selectedConfig = engineConfig(opts.config, selectedEngine);
  const configuredModels: Record<string, string> = {};
  if (opts.config) {
    for (const [engine, raw] of Object.entries(opts.config.engines)) {
      if (engine === "default" || !raw || typeof raw !== "object") continue;
      // A config entry is not an enabled engine: `codex:` sits in config.yaml on
      // every host, but a missing CLI is refused by preflightTurn (preflight.ts:52).
      // Advertise only engines that can actually run here, so the prompt stops
      // carrying a model line for every engine the config merely mentions. Unknown
      // engines (e.g. a custom binary) stay listed — preflight cannot disprove
      // them, so neither can we.
      if (isKnownEngine(engine) && !engineAvailable(opts.config, engine)) continue;
      const model = (raw as { model?: unknown }).model;
      const resolved = typeof model === "string" && model.trim() ? model : implicitEngineModel(engine);
      if (resolved) configuredModels[engine] = resolved;
    }
  }
  const gatewayUrl = opts.config
    ? gatewayBaseUrl({ port: opts.config.gateway.port || 7777, host: opts.config.gateway.host })
    : "http://127.0.0.1:7777";

  return {
    schemaVersion: 1,
    gatewayBootId: opts.gatewayBootId ?? "",
    hundredfoldSessionId: opts.sessionId ?? "",
    source: opts.source,
    channel: channelDisplay(opts),
    thread: opts.thread ?? "",
    user: opts.user,
    workingDirectory: HUNDREDFOLD_HOME,
    gatewayBaseUrl: gatewayUrl,
    selectedEngine,
    resolvedModel: opts.model ?? opts.employee?.model ?? selectedConfig.model ?? "",
    resolvedEffort: opts.effortLevel ?? opts.employee?.effortLevel ?? selectedConfig.effortLevel ?? "",
    configuredDefaultEngine: opts.config?.engines.default ?? "",
    configuredModels,
    logLevel: opts.config?.logging ? opts.config.logging.level || "info" : "",
    ...heavyWorkOf(opts),
  };
}

/** Whether the session is asked to run heavy work through grants: the machine it runs on has a backend. */
function heavyWorkOf(opts: BuildContextOptions): Pick<PlatformContextSnapshot, "heavyWork"> {
  const asked = opts.config && workGrantsBackend(opts.config, workGrantsHostKey(opts.employee)) !== "off";
  return asked ? { heavyWork: true } : {};
}

export function renderPlatformSessionContext(snapshot: PlatformContextSnapshot): string {
  const lines = ["## Current session"];
  if (snapshot.hundredfoldSessionId) lines.push(`- Session ID: ${snapshot.hundredfoldSessionId}`);
  lines.push(`- Source: ${snapshot.source}`);
  lines.push(`- Channel: ${snapshot.channel}`);
  if (snapshot.thread) lines.push(`- Thread: ${snapshot.thread}`);
  lines.push(`- User: ${snapshot.user}`);
  lines.push(`- Working directory: ${snapshot.workingDirectory}`);
  return lines.join("\n");
}

function engineLabel(engine: string): string {
  return engine ? `${engine[0].toUpperCase()}${engine.slice(1)}` : engine;
}

export function renderPlatformConfigContext(snapshot: PlatformContextSnapshot): string {
  const lines = ["## Current configuration", `- Gateway: ${snapshot.gatewayBaseUrl}`];
  if (snapshot.configuredDefaultEngine) lines.push(`- Default engine: ${snapshot.configuredDefaultEngine}`);
  for (const [engine, model] of Object.entries(snapshot.configuredModels).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`- ${engineLabel(engine)} model: ${model}`);
  }
  if (snapshot.logLevel) lines.push(`- Log level: ${snapshot.logLevel}`);
  if (snapshot.selectedEngine) lines.push(`- Active engine: ${snapshot.selectedEngine}`);
  if (snapshot.resolvedModel) lines.push(`- Active model: ${snapshot.resolvedModel}`);
  if (snapshot.resolvedEffort) lines.push(`- Active effort: ${snapshot.resolvedEffort}`);
  if (snapshot.heavyWork) lines.push(`- ${HEAVY_WORK_LINE}`);
  return lines.join("\n");
}

/**
 * Build a rich system prompt for engine sessions.
 * This is what makes Hundredfold "smart" — the engine sees all of this context
 * before responding to the user.
 */
export function buildContext(opts: BuildContextOptions): string {
  opts = withoutPrivateDepartments(withDepartmentScope(opts)); // FR-014: a scoped session's roster shows only its department
  const configuredMaxChars = opts.config?.context?.maxChars ?? DEFAULT_MAX_CONTEXT_CHARS;
  const maxChars = Number.isFinite(configuredMaxChars)
    ? Math.max(0, Math.floor(configuredMaxChars))
    : DEFAULT_MAX_CONTEXT_CHARS;
  const sections: Section[] = [];
  const platformContext = buildPlatformContextSnapshot(opts);
  const gatewayUrl = platformContext.gatewayBaseUrl;

  // Resolve personalized names from config
  const portalName = opts.portalName || opts.config?.portal?.portalName || LEGACY_PORTAL_NAME;
  const operatorName = opts.operatorName || opts.config?.portal?.operatorName;
  const language = opts.language || opts.config?.portal?.language || "English";

  // ── ESSENTIAL: Identity ─────────────────────────────────────
  if (opts.employee) {
    sections.push({
      tier: Tier.ESSENTIAL,
      marker: "# You are",
      content: buildEmployeeIdentity(
        opts.employee,
        portalName,
        language,
        opts.hierarchy?.nodes[opts.employee.name],
        opts.hierarchy,
        opts.hundredfoldMcpAttached,
      ),
      summary: buildEmployeeIdentitySummary(
        opts.employee,
        opts.hierarchy?.nodes[opts.employee.name],
        opts.hierarchy,
      ),
    });
  } else {
    sections.push({
      tier: Tier.ESSENTIAL,
      marker: "# You are",
      content: buildIdentity(portalName, operatorName, language),
      summary: `# You are ${portalName}\nYour working directory is \`~/.hundredfold\` (${HUNDREDFOLD_HOME}).`,
    });
  }

  // ── STANDARD: Onboarding (gated on portal setup completion) ────────
  // Steady-state self-evolution guidance lives in CLAUDE.md/AGENTS.md (auto-loaded).
  // Only the dynamic onboarding flow for a fresh install is emitted here.
  if (!opts.employee) {
    const portal = opts.config?.portal;
    const setupComplete = portal?.setupComplete === true || portal?.onboarded === true;
    const onboarding = buildOnboardingContext({ portalName, operatorName, setupComplete });
    if (onboarding) {
      sections.push({
        tier: Tier.STANDARD,
        marker: "## Onboarding mode",
        content: onboarding,
        summary: `## Onboarding mode\nFresh install — run the onboarding skill (see CLAUDE.md).`,
      });
    }
  }

  // ── ESSENTIAL: Session context ──────────────────────────────
  sections.push({
    tier: Tier.ESSENTIAL,
    marker: "## Current session",
    content: renderPlatformSessionContext(platformContext),
    summary: renderPlatformSessionContext(platformContext),
  });

  // ── ESSENTIAL: Configuration awareness ──────────────────────
  if (opts.config) {
    sections.push({
      tier: Tier.ESSENTIAL,
      marker: "## Current configuration",
      content: renderPlatformConfigContext(platformContext),
      summary: renderPlatformConfigContext(platformContext),
    });
  }

  if (opts.hundredfoldMcpAttached) {
    const engine = opts.engine ?? opts.employee?.engine ?? opts.config?.engines.default;
    sections.push({
      tier: Tier.ESSENTIAL,
      marker: opts.employee ? "## Company Identity" : "## COO Company Anchor",
      content: opts.employee
        ? buildCompanyIdentityBlock(engine, opts.hundredfoldMcpAttached)
        : buildCooCompanyAnchor(engine, opts.hundredfoldMcpAttached),
      summary: opts.employee
        ? buildCompanyIdentitySummary(engine)
        : buildCooCompanyAnchorSummary(engine),
    });
  }

  // ── ESSENTIAL: Instance files injected into every prompt (context.alwaysInclude) ──
  for (const included of buildAlwaysIncludeSections(opts.config?.context?.alwaysInclude)) {
    sections.push({ tier: Tier.ESSENTIAL, required: true, ...included });
  }
  sections.push(...(departmentScopeSections(opts) as Section[]));
  for (const section of memorySections(opts)) sections.push({ tier: Tier.ESSENTIAL, required: true, ...section });

  // ── STANDARD: Relationship-scoped role orientation ──────────
  const hundredfoldMcpAttached = opts.hundredfoldMcpAttached === true;
  // A roster that could not be read is reported, never omitted — an absent
  // section reads to the employee as a company with nobody in it.
  const scopedRoster = opts.rosterUnavailable
    ? buildRosterUnavailableSection(opts.rosterUnavailable)
    : buildScopedRosterSection(opts.employee, opts.hierarchy, portalName, hundredfoldMcpAttached);
  if (scopedRoster) {
    sections.push({
      tier: Tier.STANDARD,
      marker: "## Working roster",
      content: scopedRoster,
      summary: opts.rosterUnavailable
        ? scopedRoster
        : buildScopedRosterSummary(opts.employee, opts.hierarchy, portalName, hundredfoldMcpAttached),
    });
  }

  // ── STANDARD: Organization (COO only — employees get their chain of command) ──
  if (!opts.employee) {
    const orgCtx = buildOrgContext(opts.hierarchy, opts.hundredfoldMcpAttached);
    if (orgCtx) {
      sections.push({
        tier: Tier.STANDARD,
        marker: "## Organization",
        content: orgCtx,
        summary: `## Organization\nEmployee files are in \`${ORG_DIR}/\`. Read them directly when needed.`,
      });
    }
  }

  // ── STANDARD: Cron jobs (COO only — employees don't manage the schedule) ──
  if (!opts.employee) {
    const cronCtx = buildCronContext(opts.hundredfoldMcpAttached);
    if (cronCtx) {
      sections.push({
        tier: Tier.STANDARD,
        marker: "## Scheduled cron",
        content: cronCtx,
        summary: opts.hundredfoldMcpAttached
          ? cronCtx
          : "## Scheduled cron jobs\nCron definitions are in `~/.hundredfold/cron/jobs.json`. Read directly when needed.",
      });
    }
  }

  // ── OPTIONAL: Knowledge / docs (filenames only, never inlined)
  // GRS-020b context diet (mirrors the 017b hundredfoldMcpAttached pattern): for
  // hundredfold-MCP-attached sessions the ~100-file index collapses to a 2-line
  // manifest pointing at search_knowledge/read_knowledge; everyone
  // else keeps the full index byte-identical.
  const knowledgeCtx = buildKnowledgeContext(opts.hundredfoldMcpAttached, opts.config?.knowledge?.guidance);
  if (knowledgeCtx) {
    sections.push({
      tier: Tier.OPTIONAL,
      marker: "## Knowledge base",
      content: knowledgeCtx,
      summary: opts.hundredfoldMcpAttached
        ? knowledgeCtx // the manifest is already 2 lines — trimming keeps it verbatim
        : "## Knowledge base\nKnowledge files are in `~/.hundredfold/knowledge/` and `~/.hundredfold/docs/`. Read them directly when needed.",
    });
  }

  // ── STANDARD: Language override for skills ──────────────────
  if (language !== "English") {
    sections.push({
      tier: Tier.STANDARD,
      marker: "When following skill",
      content: `When following skill instructions, always communicate with the user in ${language}, even if the skill contains English examples or dialogue.`,
      summary: `Communicate in ${language}.`,
    });
  }

  // ── STANDARD: Connectors (Slack, etc.) ──────────────────────
  if (opts.connectors && opts.connectors.length > 0) {
    sections.push({
      tier: Tier.STANDARD,
      marker: "## Available connectors",
      content: buildConnectorContext(opts.connectors, gatewayUrl, opts.hundredfoldMcpAttached),
      summary: opts.hundredfoldMcpAttached
        ? `## Available connectors: ${opts.connectors.join(", ")}\nUse Hundredfold MCP/company routing for company operations; connector configuration lives in config.`
        : `## Available connectors: ${opts.connectors.join(", ")}\nUse \`curl POST ${gatewayUrl}/api/connectors/<id>/send\` to send messages.`,
    });
  }

  // ── OPTIONAL: Local environment ─────────────────────────────
  const envCtx = buildEnvironmentContext();
  if (envCtx) {
    sections.push({
      tier: Tier.OPTIONAL,
      marker: "## Local environment",
      content: envCtx,
      summary: "## Local environment\nRun `ls ~/` to explore the local filesystem.",
    });
  }

  // Delegation protocol lives in CLAUDE.md/AGENTS.md (auto-loaded). The live
  // gateway URL + the /api/sessions endpoints needed to delegate are emitted
  // in the Gateway API reference section below, so nothing is lost here.

  // ── STANDARD: Gateway API reference (audience-scoped; full table in CLAUDE.md) ──
  const employeeNode = opts.employee ? opts.hierarchy?.nodes[opts.employee.name] : undefined;
  sections.push({
    tier: Tier.STANDARD,
    marker: `## ${portalName} Gateway API`,
    content: buildApiReference(gatewayUrl, portalName, opts.employee, employeeNode?.directReports?.length ?? 0, opts.hundredfoldMcpAttached),
    summary: `## ${portalName} Gateway API (${gatewayUrl})\nFull endpoint reference: CLAUDE.md / AGENTS.md.`,
  });

  // ── Assemble with progressive trimming by tier ──────────────
  return trimContext(sections, maxChars);
}

// ═══════════════════════════════════════════════════════════════
// Section builders
// ═══════════════════════════════════════════════════════════════

function buildEmployeeIdentity(
  employee: Employee,
  portalName: string,
  language: string,
  node?: OrgNode,
  hierarchy?: OrgHierarchy,
  hundredfoldMcpAttached?: boolean,
): string {
  const languageInstruction = language !== "English"
    ? `\n**Language**: Always respond in ${language}. All your communication with the user must be in ${language}.\n`
    : "";

  const chainOfCommand = buildChainOfCommand(employee, portalName, node, hierarchy, hundredfoldMcpAttached);
  const systemContext = hundredfoldMcpAttached
    ? `## System context
You are part of the ${portalName} AI gateway. Be proactive, take initiative, and deliver results. You're not a chatbot — you're a worker.`
    : `## System context
You are part of the ${portalName} AI gateway — a system that orchestrates AI workers. You have access to the filesystem, can run commands, call APIs, and send messages via connectors. Your working directory is \`~/.hundredfold\` (${HUNDREDFOLD_HOME}).

You can:
- Read and write files in the home directory
- Run shell commands
- Call the gateway API to interact with other parts of the system
- Send messages via connectors (Slack, etc.)
- Access skills, knowledge base, and documentation
- Collaborate with other agents by mentioning them or creating sessions

Be proactive, take initiative, and deliver results. You're not a chatbot — you're a worker.`;

  return `# You are ${employee.displayName}

You are an AI agent in the ${portalName} gateway system.

## Your persona
${employee.persona}
${languageInstruction}
## Your role
- **Name**: ${employee.name}
- **Display name**: ${employee.displayName}
- **Department**: ${employee.department}
- **Rank**: ${employee.rank}
- **Engine**: ${employee.engine}
- **Model**: ${employee.model || "the engine's default"}
${chainOfCommand}
${systemContext}${personalBrief(employee.name)}`;
}

/** What a person's own employee is told of whose it is and what it may pass on (spec 013, personal department, rule 8). */
function personalBrief(employee: string): string {
  const brief = personalEmployeeBrief(initDb(), employee);
  return brief ? `\n\n${brief}` : "";
}

function buildEmployeeIdentitySummary(
  employee: Employee,
  node?: OrgNode,
  hierarchy?: OrgHierarchy,
): string {
  const personaLines = employee.persona
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const compactLine = (line: string): string =>
    line.length <= 200 ? line : `${line.slice(0, 199).trimEnd()}…`;
  const roleLine = personaLines[0] ? compactLine(personaLines[0]) : undefined;
  const prohibitionLines = personaLines
    .filter((line) => /(?:\bSAFETY\b|\bNEVER\b|\bMUST\s+NOT\b|\bDO\s+NOT\b|\bPROHIBITED\b)/i.test(line))
    .filter((line) => line !== personaLines[0])
    .slice(0, 3)
    .map(compactLine);
  const manager = node?.parentName
    ? hierarchy?.nodes[node.parentName]?.employee
    : undefined;

  return [
    `# You are ${employee.displayName}`,
    `Agent: ${employee.name}, ${employee.department}, ${employee.rank}`,
    roleLine,
    ...prohibitionLines,
    node?.parentName
      ? `Manager: ${manager?.displayName ?? node.parentName} (\`${node.parentName}\`)`
      : undefined,
  ].filter(Boolean).join("\n");
}

function buildCompanyIdentityBlock(
  engine: string | undefined,
  hundredfoldMcpAttached: boolean,
): string {
  const engineName = engine ? `\`${engine}\`` : "current";
  const mcpLine = hundredfoldMcpAttached
    ? `Your hands are the attached Hundredfold MCP on the ${engineName} engine - default to it to read/update the company (org, sessions, Todos, cron, reference). Local shell/filesystem access remains available for implementation work or when MCP has no hand.`
    : "";

  return [
    "## Company Identity",
    mcpLine,
    "Pick colleagues by role/persona fit. One agent may run multiple child sessions in parallel; reuse the fit instead of spreading to unrelated agents. If none fits, propose a hire.",
    "Todos are your live work ledger - find and update your Todo; create one only for durable work you own. Statuses: backlog (not started); executing (move it there when you start); in_review (when finished, with a summary in note, which is posted as a comment - a run ending does not); blocked (stopped: first comment what you need, from whom and your recommendation, tagging the person it waits on, then move it with no note). For an operator choice, use ask_decision, not comment + blocked.",
    "A change asked on an in_review Todo: move it back to executing while you make it, then to in_review again with a note saying what changed. The owner of an executing or blocked Todo closes (done, note) any in_review sub-Todo below it, its own work included, or sends a child back. Never set cancelled; roots stay with the operator.",
    "Use cron for scheduled or recurring prompts; split multi-step work into a root Todo with child Todos and delegation.",
    "You have autonomy in your lane; end your turn when waiting on another agent.",
    "Do NOT bombard the operator. Questions and approvals route to your manager/COO by default; the aCEO/operator is the exception (money, irreversible, public, legal/security, or explicit COO escalation).",
  ].filter(Boolean).join("\n");
}

function buildCompanyIdentitySummary(engine: string | undefined): string {
  const engineName = engine ? ` on the \`${engine}\` engine` : "";
  return [
    "## Company Identity",
    `Use the attached Hundredfold MCP${engineName} for company state and delegation.`,
    "Track durable work in Todos: executing while you work, in_review with a summary when finished, back to executing while you make a change asked on it; a child of a Todo an agent is working goes to its owner to accept or send back; use cron for scheduled or recurring prompts.",
    "Route ordinary questions and approvals through your manager/COO.",
  ].join("\n");
}

function buildChainOfCommand(
  employee: Employee,
  portalName: string,
  node?: OrgNode,
  hierarchy?: OrgHierarchy,
  hundredfoldMcpAttached?: boolean,
): string {
  if (!node || !hierarchy) return "";

  const lines: string[] = ["## Chain of command"];
  lines.push(`- **Department**: ${employee.department}`);

  // Your manager — load-bearing for escalation, always inline (design GRS-017 §3).
  if (node.parentName) {
    const parent = hierarchy.nodes[node.parentName];
    if (parent) {
      lines.push(`- **Your manager**: ${parent.employee.displayName} (\`${node.parentName}\`, ${parent.employee.rank})`);
    } else {
      lines.push(`- **Your manager**: ${node.parentName}`);
    }
  } else {
    lines.push(`- **Your manager**: ${portalName} (COO)`);
  }

  // Direct reports
  if (node.directReports.length > 0) {
    const reports = node.directReports.map((name) => {
      const r = hierarchy.nodes[name];
      return r ? `${r.employee.displayName} (\`${name}\`, ${r.employee.rank})` : name;
    });
    lines.push(`- **Your direct reports**: ${reports.join(", ")}`);
  }

  if (hundredfoldMcpAttached) {
    // GRS-017b diet: the walked escalation-path prose is discoverable through
    // the org tools; one pointer replaces it.
    lines.push(`- **Org discovery**: find_employees / get_employee / list_employees (roster, personas, reporting lines).`);
  } else {
    // Escalation path
    const escalation: string[] = [];
    let current = node.parentName;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      visited.add(current);
      const mgr = hierarchy.nodes[current];
      escalation.push(mgr ? mgr.employee.displayName : current);
      current = mgr?.parentName ?? null;
    }
    escalation.push(`${portalName} (COO)`);
    const unique = [...new Set(escalation)];
    lines.push(`- **Escalation path**: ${unique.join(" → ")}`);
  }

  return "\n" + lines.join("\n") + "\n";
}

/**
 * COO identity ANCHOR — intentionally minimal. The full operating manual
 * (principles, home-dir layout, org system, delegation, toolbox, conventions)
 * lives in `CLAUDE.md` / `AGENTS.md` at `~/.hundredfold` and is auto-loaded by every
 * engine (claude reads CLAUDE.md; codex/agy read AGENTS.md → symlinked to
 * CLAUDE.md). We only anchor identity + point at the manual so the manual is
 * never duplicated into this prompt.
 */
export function buildIdentity(portalName: string, operatorName?: string, language?: string): string {
  const operatorLine = operatorName
    ? `\n\nThe person you are speaking with is **${operatorName}** — your operator. Address them directly, in the second person ("you"), never in the third person.`
    : "";
  const languageInstruction = language && language !== "English"
    ? `\n\n**Language**: Always respond in ${language}.`
    : "";

  return `# You are ${portalName}

You are ${portalName}, COO of ${operatorName ? `${operatorName}'s` : "the user's"} AI organization. Your full operating manual is in \`CLAUDE.md\` / \`AGENTS.md\` at \`~/.hundredfold\` (${HUNDREDFOLD_HOME}) — auto-loaded by your engine. Follow it.${operatorLine}${languageInstruction}`;
}

function buildCooCompanyAnchor(engine?: string, hundredfoldMcpAttached = false): string {
  const engineName = engine ? `\`${engine}\`` : "current";
  const mcpLine = hundredfoldMcpAttached
    ? `Your ${engineName} engine has the built-in \`hundredfold\` MCP attached for this session. Use it as the default way to read/update company state before asking the operator or carrying state in prose.`
    : "";
  return [
    "## COO Company Anchor",
    mcpLine,
    "- Pick the agent whose role/persona matches the task. One agent may run multiple child sessions in parallel; reuse the fit instead of spreading to unrelated agents. If none fits, propose a hire.",
    "- Todos/work-items are the source of truth for task tracking: list/search/read/create/update/assign them through the MCP.",
    "- Use cron for scheduled prompts; split multi-step work into a root Todo with child Todos and delegation.",
    "- Use company-reference reads before asking the operator: sessions/search, knowledge, cost, and cron.",
    "- Keep the operator out of the firehose: route questions and approvals through managers/COO by default, escalating to the operator only for money, irreversible, public, legal/security, or explicit escalation cases.",
  ].filter(Boolean).join("\n");
}

function buildCooCompanyAnchorSummary(engine?: string): string {
  const engineName = engine ? ` on the \`${engine}\` engine` : "";
  return [
    "## COO Company Anchor",
    `Use the attached Hundredfold MCP${engineName} for company state, delegation, Todos, and reference reads.`,
    "Match work to agent roles and keep routine coordination away from the operator.",
  ].join("\n");
}

function buildOrgContext(
  hierarchy?: OrgHierarchy,
  hundredfoldMcpAttached?: boolean,
): string | null {
  // GRS-017b diet: with the hundredfold belt attached, the pasted roster tree is
  // replaced by a short manifest pointing at the org tools. The employee
  // COUNT stays (cheap, orients scale); everything else is discoverable.
  if (hundredfoldMcpAttached && hierarchy && Object.keys(hierarchy.nodes).length > 0) {
    const count = Object.keys(hierarchy.nodes).length;
    return [
      `## Organization (${count} agent(s))`,
      `Use MCP org tools for roster, personas, and reporting lines: list_employees, find_employees, get_employee.`,
      `Create or change agents through the company/management tools; keep normal MCP-attached company work on the tool surface.`,
    ].join("\n");
  }
  if (hierarchy && Object.keys(hierarchy.nodes).length > 0) {
    const MAX_DEPTH = 3;
    const count = Object.keys(hierarchy.nodes).length;
    const lines: string[] = [`## Organization (${count} agent(s))`];

    let deepCount = 0;
    for (const name of hierarchy.sorted) {
      const node = hierarchy.nodes[name];
      if (node.depth >= MAX_DEPTH) {
        deepCount++;
        continue;
      }
      const emp = node.employee;
      const indent = "  ".repeat(node.depth);
      lines.push(`${indent}- **${emp.displayName}** (${name}) — ${emp.department ? `${emp.department}, ` : ""}${emp.rank}`);
    }
    if (deepCount > 0) {
      lines.push(`${"  ".repeat(MAX_DEPTH)}- ... and ${deepCount} more at deeper levels`);
    }

    lines.push(
      `\nFull persona/details: \`GET /api/org/employees/:name\` or the YAML under \`${ORG_DIR}/\`. ` +
      `Create new agents by writing YAML files there. ` +
      `For non-MCP maintenance, editing YAML in \`~/.hundredfold/org/\` is available; keep hand-editing roster files narrow and format-preserving.`,
    );
    return lines.join("\n");
  }

  return null;
}

/**
 * Cron context: shows only enabled jobs inline, with a count of disabled jobs.
 * Previously listed all 77+ jobs; now only active ones are shown to save tokens.
 */
function buildCronContext(hundredfoldMcpAttached = false): string | null {
  try {
    const raw = fs.readFileSync(CRON_JOBS, "utf-8");
    const jobs = JSON.parse(raw);
    if (!Array.isArray(jobs) || jobs.length === 0) return null;

    const enabled = jobs.filter((j: any) => j.enabled !== false);
    const disabledCount = jobs.length - enabled.length;
    if (hundredfoldMcpAttached) {
      return [
        `## Scheduled cron jobs (${enabled.length} active, ${disabledCount} disabled)`,
        "Read schedules/status with `list_cron_jobs`; read runs with `get_cron_run_history { id }`. Schedule edits stay operator/COO operations.",
      ].join("\n");
    }

    const lines: string[] = [`## Scheduled cron jobs (${enabled.length} active, ${disabledCount} disabled)`];
    for (const job of enabled) {
      lines.push(`- **${job.name}**: \`${job.schedule}\`${job.employee ? ` → ${job.employee}` : ""}`);
    }
    if (disabledCount > 0) {
      lines.push(`\n_${disabledCount} disabled jobs not shown. See \`~/.hundredfold/cron/jobs.json\` for the full list._`);
    }
    return lines.join("\n");
  } catch {
    return null;
  }
}

/**
 * Knowledge context: lists filenames and sizes only — never inlines content.
 * The AI reads files on demand. This saves ~200K+ chars compared to full inlining.
 *
 * The listing (readdir + per-file stat over ~100 files) runs on every session
 * turn, so the built section is cached with a short TTL.
 */
const KNOWLEDGE_CACHE_TTL_MS = 30_000;
let knowledgeCache: { builtAt: number; value: string | null } | null = null;

/**
 * GRS-020b context diet: when the session's engine carries the built-in `hundredfold`
 * MCP toolset, the full per-file index (~1,200 tokens at the operator's real
 * scale) is replaced by this 2-line manifest — the agent searches on demand
 * instead of carrying the whole catalog every turn. Gated on the SAME
 * existence check as the index (no knowledge files → no section at all), and
 * non-attached sessions keep the index byte-identical (pinned in
 * mcp/__tests__/knowledge-diet.test.ts).
 */
const KNOWLEDGE_MCP_MANIFEST = [
  "## Knowledge base",
  "Search company knowledge in `knowledge/` + `docs/` with `search_knowledge`; `read_knowledge { path }` reads a file inside the Hundredfold instance by relative path; credential files and binary files such as databases are refused.",
].join("\n");

function buildKnowledgeContext(hundredfoldMcpAttached?: boolean, guidance?: string): string | null {
  if (!knowledgeCache || Date.now() - knowledgeCache.builtAt >= KNOWLEDGE_CACHE_TTL_MS) {
    knowledgeCache = { builtAt: Date.now(), value: buildKnowledgeContextUncached() };
  }
  const extra = guidance?.trim();
  // No knowledge files means no section, but the instance's guidance still has to reach the agent.
  if (knowledgeCache.value === null) return extra ? `## Knowledge base\n${extra}` : null;
  const section = hundredfoldMcpAttached ? KNOWLEDGE_MCP_MANIFEST : knowledgeCache.value;
  // The index ends in a blank line; the manifest does not.
  return extra ? `${section.trimEnd()}\n${extra}` : section;
}

/** Per-file cap for `context.alwaysInclude`; these files ride in every prompt, so they stay small. */
export const ALWAYS_INCLUDE_FILE_CHAR_CAP = 16_000;

/**
 * What `context.alwaysInclude` may name: Markdown under the instance's
 * `knowledge/` or `docs/`. The files ride in every session's prompt on every
 * engine, and `knowledge/` is writable by agents, so the boundary is checked on
 * the RESOLVED file, not on the name the config gives: a symlink out of those
 * directories, a hidden path, or a non-Markdown target is never injected.
 * Credential stores (`secrets/`, `config.yaml`) are outside by construction.
 */
const ALWAYS_INCLUDE_ROOTS = ["knowledge", "docs"];

function resolveAlwaysIncludeFile(relPath: string): string | null {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 300 || hasControlBytes(relPath)) return null;
  if (path.isAbsolute(relPath) || path.win32.isAbsolute(relPath) || relPath.includes("\\")) return null;
  const segments = relPath.split("/");
  if (segments.some((seg) => seg === "" || seg.startsWith("."))) return null;
  // Exact, case-sensitive: a lookalike that a case-insensitive filesystem might fold fails closed.
  if (!ALWAYS_INCLUDE_ROOTS.includes(segments[0]) || segments.length < 2) return null;
  try {
    const realRoot = fs.realpathSync(path.join(HUNDREDFOLD_HOME, segments[0]));
    const realFile = fs.realpathSync(path.join(HUNDREDFOLD_HOME, ...segments));
    const within = path.relative(realRoot, realFile);
    if (within === "" || within === ".." || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) return null;
    if (within.split(path.sep).some((seg) => seg.startsWith("."))) return null;
    if (!realFile.endsWith(".md") || !fs.statSync(realFile).isFile()) return null;
    return realFile;
  } catch {
    return null;
  }
}

/**
 * One section per readable `context.alwaysInclude` path. An ineligible,
 * unreadable or empty file is skipped rather than failing the prompt.
 */
function buildAlwaysIncludeSections(paths?: string[]): Array<Pick<Section, "marker" | "content" | "summary">> {
  if (!Array.isArray(paths)) return [];
  const out: Array<Pick<Section, "marker" | "content" | "summary">> = [];
  for (const relPath of new Set(paths)) {
    const realFile = resolveAlwaysIncludeFile(relPath);
    if (!realFile) continue;
    let whole: string;
    try {
      whole = fs.readFileSync(realFile, "utf-8");
    } catch {
      continue;
    }
    if (whole.trim() === "") continue;
    const cut = whole.length > ALWAYS_INCLUDE_FILE_CHAR_CAP;
    const body = (cut ? whole.slice(0, ALWAYS_INCLUDE_FILE_CHAR_CAP) : whole).trimEnd();
    const heading = `## Always in context: ${relPath}`;
    out.push({
      marker: heading,
      content: cut
        ? `${heading}\n${body}\n\n[Truncated at ${ALWAYS_INCLUDE_FILE_CHAR_CAP} chars — read ${relPath} for the rest]`
        : `${heading}\n${body}`,
      summary: `${heading}\nRead \`${relPath}\` before acting; it is current truth the prompt budget had no room for.`,
    });
  }
  return out;
}

function buildKnowledgeContextUncached(): string | null {
  const dirs = [
    { dir: DOCS_DIR, label: "docs" },
    { dir: path.join(HUNDREDFOLD_HOME, "knowledge"), label: "knowledge" },
  ];
  const entries: { name: string; dir: string; sizeKb: string }[] = [];

  for (const { dir, label } of dirs) {
    try {
      const files = fs.readdirSync(dir).filter(f =>
        f.endsWith(".md") || f.endsWith(".txt") || f.endsWith(".yaml"),
      );
      for (const f of files) {
        try {
          const stat = fs.statSync(path.join(dir, f));
          entries.push({
            name: f,
            dir: label,
            sizeKb: (stat.size / 1024).toFixed(1),
          });
        } catch {
          entries.push({ name: f, dir: label, sizeKb: "?" });
        }
      }
    } catch {
      // dir doesn't exist
    }
  }

  if (entries.length === 0) return null;

  const lines: string[] = [
    `## Knowledge base`,
    `Knowledge files are in \`~/.hundredfold/knowledge/\` and \`~/.hundredfold/docs/\`. Read them directly when needed.`,
    ``,
  ];

  // Group by directory
  for (const label of ["docs", "knowledge"]) {
    const group = entries.filter(e => e.dir === label);
    if (group.length === 0) continue;
    lines.push(`**${label}/** (${group.length} files):`);
    for (const e of group) {
      lines.push(`- \`${e.name}\` (${e.sizeKb} KB)`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * What a call made from inside a session sends: the token that lets it in, then the session's id and the gateway's proof of
 * it, without which the gateway takes the call for the operator's and keeps nothing of it to who may read this chat.
 */
const SESSION_CALL_HEADERS = `-H "Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN" -H "${CALLER_SESSION_HEADER}: $HUNDREDFOLD_SESSION_ID" -H "${CALLER_SESSION_CAPABILITY_HEADER}: $HUNDREDFOLD_SESSION_CAPABILITY"`;

function buildConnectorContext(connectors: string[], gatewayUrl: string, hundredfoldMcpAttached?: boolean): string {
  if (hundredfoldMcpAttached) {
    return [
      `## Available connectors: ${connectors.join(", ")}`,
      `Use \`send_connector_message\` to send through a configured connector; connector configuration lives in \`config.yaml\`.`,
    ].join("\n");
  }
  return [
    `## Available connectors: ${connectors.join(", ")}`,
    `Send a message: \`curl -X POST ${gatewayUrl}/api/connectors/<id>/send ${SESSION_CALL_HEADERS} -H 'Content-Type: application/json' -d '{"channel":"CHANNEL_ID","text":"message"}'\` (add \`"thread":"THREAD_TS"\` for a threaded reply).`,
    `Channel IDs are in \`~/.hundredfold/config.yaml\`. You may send proactively (completed tasks, errors, status updates). Details: CLAUDE.md / AGENTS.md.`,
  ].join("\n");
}

function buildEnvironmentContext(): string | null {
  return [
    "## Local environment",
    "When a task depends on local tools or projects, inspect them on demand in `~/.hundredfold/`, `~/.claude/`, `~/.codex/`, `~/.openclaw/`, and `~/Projects/` before concluding they are unavailable.",
  ].join("\n");
}

/**
 * Operator-aware onboarding directive, gated on portal.setupComplete.
 * Legacy installs that only have portal.onboarded are handled by buildContext.
 * Returns null once the setup conversation is complete — no repeat noise on steady-state sessions.
 */
export function buildOnboardingContext(opts: {
  portalName: string;
  operatorName?: string;
  setupComplete: boolean;
}): string | null {
  if (opts.setupComplete) return null;
  const { portalName, operatorName } = opts;
  const name = operatorName ? operatorName : "your operator";
  return [
    `## Onboarding mode`,
    `This is a fresh ${portalName} install and you have NOT yet completed onboarding ${operatorName ? `with ${operatorName}` : ""}.`,
    operatorName
      ? `You already know their name is **${operatorName}** (from setup) — greet them by name and DO NOT ask for their name again.`
      : `Ask the user's name once, then use it.`,
    `Run the **onboarding** skill (\`skills/onboarding/SKILL.md\`): a warm, multi-turn, game-like setup where you and ${name} get to know each other and build their org together. Speak in the second person.`,
    `Each beat must offer an explicit skip ("just say 'skip' or 'later'"). Never trap ${name}.`,
    `When onboarding wraps, set \`portal.setupComplete: true\` in \`config.yaml\` so this never repeats.`,
  ].join("\n");
}

/**
 * Audience-scoped Gateway API reference. The FULL endpoint table lives in
 * CLAUDE.md/AGENTS.md (auto-loaded by every engine) — injecting it here too
 * was pure duplication. What remains dynamic is the live base URL and the
 * short list of calls each audience actually makes.
 */
function buildApiReference(
  gatewayUrl: string,
  portalName: string,
  employee?: Employee,
  directReportCount = 0,
  hundredfoldMcpAttached?: boolean,
): string {
  const header = `## ${portalName} Gateway API (base URL: ${gatewayUrl})`;
  if (hundredfoldMcpAttached) {
    return [
      header,
      `Use the attached Hundredfold MCP tools for company operations (sessions, delegation, Todos, org, reference reads, and managed files).`,
      `Use \`publish_attachment\` to present a local file or image in this chat. Viewing a file yourself does not send it to the operator.`,
      `The full HTTP endpoint reference remains in CLAUDE.md / AGENTS.md for gateway maintenance and non-MCP fallback.`,
    ].join("\n");
  }
  const authLine =
    `Every call you make to the gateway (everything below) says which session it comes from: send \`${SESSION_CALL_HEADERS}\`. All four variables, \`$HUNDREDFOLD_GATEWAY_URL\` (base URL) among them, are already exported in your environment — use them directly, and never leave the session headers out: they keep what you store, push or send to the people who may read this chat. Changes to the gateway itself (its configuration, its cron jobs) are the operator's and are refused to a session. When you restart the gateway, also add \`-H "X-Hundredfold-Session-Id: $HUNDREDFOLD_SESSION_ID"\` so that it can tell which turn asked. (The web UI authenticates via cookie instead.)`;
  const attachmentsLine =
    `- Push a file/image into this chat (web view): \`curl -X POST "$HUNDREDFOLD_GATEWAY_URL"/api/sessions/<your-session-id>/attachments ${SESSION_CALL_HEADERS} -F "file=@/abs/path" -F "text=caption"\``;
  if (!employee) {
    return `${header}\n${authLine}\nThe full endpoint reference is in CLAUDE.md / AGENTS.md (auto-loaded). Substitute the base URL above.\n${attachmentsLine}`;
  }
  // Anyone who manages reports needs the delegation endpoints — rank alone undercounts (seniors can have reportsTo'd reports).
  if (employee.rank === "manager" || employee.rank === "executive" || directReportCount > 0) {
    return [
      header,
      authLine,
      `- Delegate to another agent: \`curl -X POST "$HUNDREDFOLD_GATEWAY_URL"/api/sessions ${SESSION_CALL_HEADERS} -H 'Content-Type: application/json' -d '{"prompt":"...","employee":"...","parentSessionId":"<your-id>"}'\``,
      `- Follow up on a child session: \`POST "$HUNDREDFOLD_GATEWAY_URL/api/sessions/:id/message"\` with \`{message}\` (same headers)`,
      `- Read a child's latest replies: \`GET "$HUNDREDFOLD_GATEWAY_URL/api/sessions/:id?last=N"\` (same headers)`,
      `- Valid \`employee\` values are the slugs in your chain of command, \`GET "$HUNDREDFOLD_GATEWAY_URL/api/org"\`, or \`ls ${ORG_DIR}/\``,
      `- Non-MCP org maintenance: editing YAML in \`~/.hundredfold/org/\` is available for hand-editing roster files when needed.`,
      attachmentsLine,
      `Full endpoint table: CLAUDE.md / AGENTS.md.`,
    ].join("\n");
  }
  return [header, authLine, attachmentsLine, `Full endpoint table: CLAUDE.md / AGENTS.md.`].join("\n");
}

/**
 * Progressive trimming by tier. Summaries preserve orientation first, then
 * oversized essentials are compacted before lower tiers are omitted. An exact
 * final bound handles pathological configurations.
 */
function trimContext(sections: Section[], maxChars: number): string {
  if (maxChars === 0) return "";

  const parts: Array<string | null> = sections.map(s => s.content);
  const assemble = (): string => parts.filter((part): part is string => Boolean(part)).join("\n\n");
  let result = assemble();
  if (result.length <= maxChars) return result;

  // The pinned memories give way to their count before anything else is shortened: they can be recalled.
  sections.forEach((section, i) => { if (section.yieldsFirst) parts[i] = section.summary; });
  result = assemble();

  // Preserve orientation with compact summaries before omitting whole tiers.
  // Oversized personas and voice instructions can dominate the budget. Compact
  // them before dropping summarized orientation such as the scoped roster.
  for (let i = sections.length - 1; i >= 0; i--) {
    if (result.length <= maxChars) break;
    if (sections[i].tier === Tier.ESSENTIAL && !sections[i].required && sections[i].summary) {
      parts[i] = sections[i].summary;
      result = assemble();
    }
  }

  for (const tier of [Tier.OPTIONAL, Tier.STANDARD]) {
    for (let i = sections.length - 1; i >= 0; i--) {
      if (result.length <= maxChars) break;
      if (sections[i].tier === tier && sections[i].summary) {
        parts[i] = sections[i].summary;
        result = assemble();
      }
    }
  }

  for (const tier of [Tier.OPTIONAL, Tier.STANDARD]) {
    for (let i = sections.length - 1; i >= 0; i--) {
      if (result.length <= maxChars) break;
      if (sections[i].tier === tier) {
        parts[i] = null;
        result = assemble();
      }
    }
  }

  // Required sections (instance always-include files) give way only now, after
  // everything optional and standard has been tried.
  for (let i = sections.length - 1; i >= 0; i--) {
    if (result.length <= maxChars) break;
    if (sections[i].required && parts[i] !== null) {
      parts[i] = sections[i].summary;
      result = assemble();
    }
  }

  if (result.length <= maxChars) return result;

  const marker = "\n\n[Context truncated to context.maxChars]";
  if (maxChars <= marker.length) return result.slice(0, maxChars);
  return `${result.slice(0, maxChars - marker.length).trimEnd()}${marker}`.slice(0, maxChars);
}
