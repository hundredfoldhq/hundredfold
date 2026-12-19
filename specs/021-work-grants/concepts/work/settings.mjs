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
  const A1 = { grants: 32, each: 8, sessions: 12, cont: 12, free: 8, uncovered: 3 }, A2 = { grants: 8, each: 8, sessions: 3, cont: 0, free: 5, uncovered: 0 };
  const intro = `<section class="h-sset" aria-label="Work grants"><div class="h-inset h-inset--pad">${field("Work grants", sw(state !== "off", "Work grants"), "Agents ask for a grant before heavy work such as a test suite or a build, and wait their turn if the machine is busy. Sessions are never held back, only the heavy work is.")}</div>${state === "off" ? `<p class="w-offnote">${ic("check", 14)}<span>Off, as it is by default. Agents are not told about grants and the Work page is not shown. Nothing about how they run commands changes.</span></p>` : ""}</section>`;
  const enforced = (name, cpus, o) => `<section class="w-mc" aria-label="${esc(name)}"><header class="w-mc__h"><h3 class="h-mono w-mc__n">${esc(name)}</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Held by this machine", "How heavy work runs on " + name, "h-sel--wide"), "The machine itself keeps work inside its limits.")}
${field("Grants", step(o.grants, cpus, "CPUs set aside for grants on " + name), `${o.each} CPUs each, so at most ${o.grants / o.each} run at once. The rest wait their turn.`)}
${field("All agent sessions together", step(o.sessions, cpus, "CPUs shared by all agent sessions on " + name), "One shared limit for every session on this machine, so many sessions cannot starve a build.")}
${o.cont ? field("Containers", `${chip(`Share ${o.cont} CPUs`, { tone: "success", icon: ic("check", 12) })}${step(o.cont, cpus, "CPUs shared by containers on " + name)}`, "All containers on the machine, however they were started, together stay inside this.") : field("Containers", chip("Not limited", { tone: "warning", icon: ic("alert", 12) }), "They can use any CPU, and the Work page shows what they use. A limit needs a one-off step by an administrator.")}
${field("Kept free", `<span class="w-sum2 h-num"><b>${o.free}</b> CPUs</span>`, o.cont ? `${o.grants} + ${o.sessions} + ${o.cont} + ${o.free} = ${cpus} CPUs. Nothing else is promised to work grants.` : `${o.grants} + ${o.sessions} + ${o.free} = ${cpus} CPUs; containers use whatever is left.`)}
${o.uncovered ? `<p class="w-mc__note w-mc__note--warn">${ic("clock", 14)}<span><b>${o.uncovered} running sessions are not covered yet.</b> They keep their old limits until they next start; the Work page counts them down.</span></p>` : ""}
${field("Longest a grant may run", select("30 minutes", "Longest a grant may run on " + name, "h-sel--short"), "Then the work is stopped and the grant ends as timed out")}</section>`;
  const coop = `<section class="w-mc w-mc--coop" aria-label="remote-pool"><header class="w-mc__h"><h3 class="h-mono w-mc__n">remote-pool</h3>${chip("Cooperative", { icon: ic("hand", 12), cls: "w-kind w-kind--cooperative" })}<span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Sent to another machine by a command", "How heavy work runs on remote-pool", "h-sel--wide"), "Agents are asked to use your command. They are not held to it.")}
${field("Command agents use", input("remote-run --pool build", "Command agents use", true), "Hundredfold does not provide this command")}
${field("CPUs asked for at once", step(4, 8, "CPUs asked for at once on remote-pool"), "A limit agents are asked to keep to")}
<p class="w-mc__note">${ic("eye", 14)}<span>Hundredfold records when each run starts, ends and how it went. It cannot see that machine's CPU, so the Work page never shows it as measured or enforced.</span></p></section>`;
  const setup = `<section class="w-mc w-mc--setup" aria-label="build-03"><header class="w-mc__h"><h3 class="h-mono w-mc__n">build-03</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${chip("Needs a one-off setup", { tone: "warning", icon: ic("alert", 12) })}</header>
<div class="w-setup"><p class="w-setup__t"><b>Step 1, for this machine's administrator.</b> It needs administrator rights, which Hundredfold never asks for, so someone who has them runs this once on build-03:</p>
<div class="w-code"><code class="h-mono">sudo hundredfold work setup</code>${btn("Copy command", { v: "tertiary", icon: ic("copy", 14) })}</div>
<p class="w-setup__d">It lets Hundredfold set CPU limits for its own work on this machine, and changes nothing else. Held by this machine, as chosen; until step 1 has run, build-03 is not used and the other machines carry on.</p>
<div class="w-setup__a">${btn("Check again", { v: "secondary", icon: ic("refresh", 14) })}<span class="w-setup__s">${ic("clock", 12)}Last checked 15:02: not set up yet</span></div></div>
<div class="w-setup w-setup--c"><p class="w-setup__t"><b>Step 2, optional: a limit for containers.</b> Docker is installed here. Without a limit, containers are not limited: a test that starts a database and a browser can use every CPU, grant or no grant, and the Work page shows what they use.</p>
<div class="w-code"><code class="h-mono">sudo hundredfold work docker-setup --cpus 12</code>${btn("Copy command", { v: "tertiary", icon: ic("copy", 14) })}</div>
<p class="w-setup__warn">${ic("alert", 14)}<span><b>Read before running.</b> It applies to <b>every container on this machine</b>, including long-running ones that have nothing to do with Hundredfold. <b>Docker restarts once</b>, which stops the containers that are running.</span></p>
<div class="w-setup__a">${btn("Check again", { v: "secondary", icon: ic("refresh", 14) })}<span class="w-setup__s">${ic("clock", 12)}Containers: not limited</span></div></div></section>`;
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
.w-setup__warn{display:flex;align-items:flex-start;gap:var(--s2);padding:var(--s3);border-radius:var(--r-md);background:var(--warning-soft);color:var(--warning-soft-foreground);font-size:var(--fs-sm);line-height:1.4rem}
`;
