// The Work section of Settings, shared by all three concepts. Three states: off; on, with a backend per machine;
// and a machine that needs a one-off setup command run by its administrator.
import { kit, esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { settingsTab } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/pages.mjs";
import { desktop } from "./shell.mjs";

export function settingsWork(ctx, state) {
  const k = kit(ctx), { ic, sw, btn, chip } = k;
  const data = { ...ctx.data, settingsV3: { ...ctx.data.settingsV3, sections: [...ctx.data.settingsV3.sections.slice(0, 8), "Work", ...ctx.data.settingsV3.sections.slice(8)] } };
  const c2 = { ...ctx, data };
  const field = (label, ctrl, hint = "") => `<div class="h-frow"><div class="h-frow__t"><span class="h-frow__l">${label}</span>${hint ? `<span class="h-frow__h">${hint}</span>` : ""}</div><div class="h-frow__c">${ctrl}</div></div>`;
  const select = (value, label, cls = "") => `<div class="select"><button class="select__trigger h-sel ${cls}" type="button" aria-label="${esc(label)}: ${esc(value)}"><span class="select__value">${esc(value)}</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div>`;
  const step = (v, of, label) => `<div class="w-step" role="group" aria-label="${esc(label)}">${btn("Fewer", { v: "tertiary", only: true, icon: ic("chevdown", 16), cls: "w-step__b" })}<span class="w-step__v h-num"><b>${v}</b> of ${of}</span>${btn("More", { v: "tertiary", only: true, icon: ic("chevup", 16), cls: "w-step__b" })}</div>`;
  const input = (value, label, mono = false) => `<input class="input input--secondary w-in ${mono ? "h-mono" : ""}" value="${esc(value)}" aria-label="${esc(label)}" readonly>`;
  const A1 = { grants: 32, each: 8, sessions: 12, eachS: 4, maxRun: 60, cont: 12, free: 8, uncovered: 3 }, A2 = { grants: 8, each: 8, sessions: 3, eachS: 2, maxRun: 30, cont: 0, free: 5, uncovered: 0 };
  const intro = `<section class="h-sset" aria-label="Work grants"><div class="h-inset h-inset--pad">${field("Work grants", sw(state !== "off", "Work grants"), "Agents ask for a grant before heavy work such as a test suite or a build, and wait their turn if the machine is busy. Sessions are never held back, only the heavy work is.")}</div>${state === "off" ? `<p class="w-offnote">${ic("check", 14)}<span>Off, as it is by default. Agents are not told about grants and the Work page is not shown. Nothing about how they run commands changes.</span></p>` : ""}</section>`;
  const enforced = (name, cpus, o) => `<section class="w-mc" aria-label="${esc(name)}"><header class="w-mc__h"><h3 class="h-mono w-mc__n">${esc(name)}</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${o.cont ? "" : chip("Containers not limited", { tone: "warning", icon: ic("alert", 12) })}${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Held by this machine", "How heavy work runs on " + name, "h-sel--wide"), "The machine itself holds grants and agent sessions to their limits. Containers are separate, below.")}
${field("Grants", step(o.grants, cpus, "CPUs set aside for grants on " + name), `${o.each} CPUs each, so at most ${o.grants / o.each} run at once. The rest wait their turn.`)}
${field("Each agent session", step(o.eachS, cpus, "CPUs one agent session may use on " + name), "No single session can take more than this.")}
${field("All agent sessions together", step(o.sessions, cpus, "CPUs shared by all agent sessions on " + name), "One shared limit for every session on this machine, so many sessions cannot starve a build.")}
${o.cont ? field("Containers", `${chip(`Share ${o.cont} CPUs`, { tone: "success", icon: ic("check", 12) })}${step(o.cont, cpus, "CPUs shared by containers on " + name)}`, "All containers on the machine share this, except ones that name their own parent group. Image builds are not yet tested and may not be covered.") : field("Containers", chip("Not limited", { tone: "warning", icon: ic("alert", 12) }), "Until an administrator runs the Docker step (see build-03 for what it does), containers can use any CPU. The Work page shows what they use.")}
${field("Kept free", `<span class="w-sum2 h-num"><b>${o.free}</b> CPUs</span>`, o.cont ? `${o.grants} + ${o.sessions} + ${o.cont} + ${o.free} = ${cpus} CPUs. Nothing else is promised to work grants.` : `${o.grants} + ${o.sessions} + ${o.free} = ${cpus} CPUs; containers use whatever is left. Not guaranteed while containers are not limited.`)}
${o.uncovered ? `<p class="w-mc__note w-mc__note--warn">${ic("clock", 14)}<span><b>${o.uncovered} running sessions are not covered yet.</b> They have no limit until they next start.</span></p>` : ""}
${field("Longest a grant may run", select(o.maxRun + " minutes", "Longest a grant may run on " + name, "h-sel--short"), o.maxRun === 60 ? "Then the work is stopped and the grant ends as timed out" : "Changed for this machine; the default is 60. Then the work is stopped and the grant ends as timed out")}
${field("Longest a request waits", select("25 minutes", "Longest a request waits on " + name, "h-sel--short"), "Then the agent is told to try again; it keeps its place if it asks again within ten minutes")}</section>`;
  const coop = `<section class="w-mc w-mc--coop" aria-label="remote-pool"><header class="w-mc__h"><h3 class="h-mono w-mc__n">remote-pool</h3>${chip("Asked, not enforced", { icon: ic("hand", 12), cls: "w-kind w-kind--cooperative" })}<span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Sent to another machine by a command", "How heavy work runs on remote-pool", "h-sel--wide"), "Agents are asked to use your command. They are not held to it.")}
${field("Command agents use", input("remote-run --pool build", "Command agents use", true), "Hundredfold does not provide this command")}
${field("Grants at once", select("Up to 2 grants at once", "Grants at once on remote-pool", "h-sel--wide"), "A limit agents are asked to keep to. It counts grants, not CPUs, and Hundredfold does not enforce it.")}
<p class="w-mc__note">${ic("eye", 14)}<span>Hundredfold records when each run starts, ends and how it went. It cannot see that machine's CPU, so the Work page never shows it as measured or enforced.</span></p></section>`;
  const lines = (arr) => `<div class="w-code"><div class="w-code__l">${arr.map((l) => `<code class="h-mono${l.startsWith("#") ? " w-code__c" : ""}">${esc(l)}</code>`).join("")}</div>${btn("Copy commands", { v: "tertiary", icon: ic("copy", 14) })}</div>`;
  const setup = `<section class="w-mc w-mc--setup" aria-label="build-03"><header class="w-mc__h"><h3 class="h-mono w-mc__n">build-03</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${chip("Containers not limited", { tone: "warning", icon: ic("alert", 12) })}${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Held by this machine", "How heavy work runs on build-03", "h-sel--wide"), "Grants and agent session limits work now, without any setup.")}
${field("Grants", step(16, 32, "CPUs set aside for grants on build-03"), "8 CPUs each, so at most 2 run at once.")}
${field("All agent sessions together", step(6, 32, "CPUs shared by all agent sessions on build-03"), "One shared limit for every session on this machine.")}
${field("Containers", chip("Not limited", { tone: "warning", icon: ic("alert", 12) }), "Docker is installed here. Until the step below is run, containers can use every CPU, and the Work page shows what they use.")}
${field("Kept free", `<span class="w-sum2 h-num"><b>4</b> CPUs after the step</span>`, "16 + 6 + 6 + 4 = 32 CPUs once containers share 6. Not guaranteed until then.")}
<div class="w-setup w-setup--c"><p class="w-setup__t"><b>Optional: limit containers, for this machine's administrator.</b> It needs administrator rights, which Hundredfold never has, so someone who does runs it once on build-03 and sets how many CPUs containers share. Three plain steps:</p>
<ol class="w-stepl"><li><span><b>1.</b> Create the containers group with its CPU ceiling (6 CPUs)</span><code class="h-mono">sudo &lt;create the containers group, ceiling 6 CPUs&gt;</code></li><li><span><b>2.</b> Make it Docker's default parent group</span><code class="h-mono">sudo &lt;set it as Docker's default parent group&gt;</code></li><li><span><b>3.</b> Restart Docker</span><code class="h-mono">sudo &lt;restart Docker&gt;</code></li></ol>
<p class="w-setup__d">The exact commands are settled in the plan; these lines are placeholders.</p>
${btn("Copy commands", { v: "tertiary", icon: ic("copy", 14), cls: "w-copyall" })}
<p class="w-setup__warn">${ic("alert", 14)}<span><b>Read before running.</b> It applies to <b>every container on this machine</b>, including long-running ones that have nothing to do with Hundredfold. <b>Docker restarts once</b>, which stops the containers that are running. It can be undone the same way, with the limit removed.</span></p>
<div class="w-setup__a">${btn("Check again", { v: "secondary", icon: ic("refresh", 14) })}<span class="w-setup__s">${ic("clock", 12)}Last checked 15:02: containers not limited</span></div></div></section>`;
  const machines = state === "off" ? "" : `<section class="h-sset" aria-label="Machines"><h2 class="h-sset__h">Machines</h2><p class="h-sset__d">Each machine chooses how its heavy work runs. Add one with its address; Hundredfold checks it before it is used.</p><div class="w-mcs">${state === "setup" ? `<section class="w-mc w-mc--sum" aria-label="atlas-1"><header class="w-mc__h"><h3 class="h-mono w-mc__n">atlas-1</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="w-mc__s">64 CPUs: 32 for grants, 12 for agent sessions, 12 for containers, 8 kept free</span><span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header></section>` + setup : enforced("atlas-1", 64, A1) + coop + enforced("atlas-2", 16, A2)}</div><div class="w-mcs__add">${btn("Add a machine", { v: "secondary", icon: ic("plus", 14) })}</div></section>`;
  const body = `<div class="w-set">${intro}${machines}</div>`;
  const tab = settingsTab(c2, { title: "Work", body, tag: false, saved: true });
  return desktop(ctx, { body: tab, title: "Work", label: "Settings", tabKey: "settings", active: "settings" });
}

export const cssS = String.raw`
.w-set{display:flex;flex-direction:column;gap:var(--s5)}
.w-offnote{display:flex;align-items:flex-start;gap:var(--s2);margin-top:var(--s2);padding:var(--s3);border-radius:var(--r-md);background:var(--surface-secondary);font-size:var(--fs-sm);color:var(--ink-2)}
.w-mcs{display:flex;flex-direction:column;gap:var(--s3)}
.w-mcs__add{padding-top:var(--s3)}
.w-mc{display:flex;flex-direction:column;gap:var(--s1);padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary)}
.w-mc--coop{outline:1.5px dashed var(--muted);outline-offset:-1.5px}
.w-mc--setup{outline:1.5px solid var(--warning);outline-offset:-1.5px}
.w-mc__h{display:flex;align-items:center;gap:var(--s2);padding-bottom:var(--s2)}
.w-mc__n{font-size:var(--fs-md);font-weight:600}
.w-mc__note{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s3);margin-top:var(--s2);border-radius:var(--r-md);background:var(--surface);font-size:var(--fs-sm)}
.w-step{display:inline-flex;align-items:center;gap:var(--s2)}
.w-step__v{min-width:72px;text-align:center;font-size:var(--fs-sm)}
.w-in{width:260px}
.w-setup{display:flex;flex-direction:column;gap:var(--s3);padding:var(--s3);border-radius:var(--r-md);background:var(--surface)}
.w-setup__t,.w-setup__d{font-size:var(--fs-sm);line-height:1.4rem}
.w-setup__d{color:var(--ink-2)}
.w-code{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary)}
.w-code code{font-size:var(--fs-sm);overflow:auto;white-space:nowrap}
.w-setup__a{display:flex;align-items:center;gap:var(--s3);flex-wrap:wrap}
.w-setup__s{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);color:var(--ink-2)}
`;

export const cssS2 = String.raw`
.w-mc__note--warn{background:var(--warning-soft);color:var(--warning-soft-foreground)}
.w-mc--sum .w-mc__h{padding-bottom:0;flex-wrap:wrap}
.w-mc__s{font-size:var(--fs-sm);color:var(--ink-2)}
.w-sum2{font-size:var(--fs-sm)}
.w-setup--c{margin-top:var(--s2)}
.w-code__l{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 100%}
.w-code__l code{white-space:pre-wrap;overflow-wrap:anywhere}
.w-code:has(.w-code__l){flex-wrap:wrap}
.w-code__c{color:var(--ink-2)}
.w-stepl{display:flex;flex-direction:column;gap:var(--s3);margin:0;padding:0;font-size:var(--fs-sm);list-style:none}
.w-stepl li{display:flex;flex-direction:column;gap:4px;padding-left:var(--s1)}
.w-stepl code{display:block;padding:var(--s2) var(--s3);border-radius:var(--r-md);background:var(--surface-secondary);font-size:var(--fs-sm);white-space:pre-wrap;overflow-wrap:anywhere}
.w-copyall{align-self:flex-start}
.w-setup__warn{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s3);border-radius:var(--r-md);background:var(--warning-soft);color:var(--warning-soft-foreground);font-size:var(--fs-sm);line-height:1.4rem}
`;
