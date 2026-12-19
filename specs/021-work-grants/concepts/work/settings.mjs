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
  const intro = `<section class="h-sset" aria-label="Work grants"><div class="h-inset h-inset--pad">${field("Work grants", sw(state !== "off", "Work grants"), "Agents ask for a grant before heavy work such as a test suite or a build, and wait their turn if the machine is busy. Sessions are never held back, only the heavy work is.")}</div>${state === "off" ? `<p class="w-offnote">${ic("check", 14)}<span>Off, as it is by default. Agents are not told about grants and the Work page is not shown. Nothing about how they run commands changes.</span></p>` : ""}</section>`;
  const enforced = (name, cpus, set, ready = true) => `<section class="w-mc" aria-label="${esc(name)}"><header class="w-mc__h"><h3 class="h-mono w-mc__n">${esc(name)}</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Held by this machine", "How heavy work runs on " + name, "h-sel--wide"), "The machine itself keeps work inside its limit, including work in containers.")}
${field("CPUs set aside for grants", step(set, cpus, "CPUs set aside on " + name), `${cpus - set} stay free for everything else`)}
${field("Longest a grant may run", select("30 minutes", "Longest a grant may run on " + name, "h-sel--short"), "Then the work is stopped and the grant ends as timed out")}</section>`;
  const coop = `<section class="w-mc w-mc--coop" aria-label="remote-pool"><header class="w-mc__h"><h3 class="h-mono w-mc__n">remote-pool</h3>${chip("Cooperative", { icon: ic("hand", 12), cls: "w-kind w-kind--cooperative" })}<span class="h-grow"></span>${chip("Ready", { tone: "success", icon: ic("check", 12) })}</header>
${field("How heavy work runs here", select("Sent to another machine by a command", "How heavy work runs on remote-pool", "h-sel--wide"), "Agents are asked to use your command. They are not held to it.")}
${field("Command agents use", input("remote-run --pool build", "Command agents use", true), "Hundredfold does not provide this command")}
${field("CPUs asked for at once", step(4, 8, "CPUs asked for at once on remote-pool"), "A limit agents are asked to keep to")}
<p class="w-mc__note">${ic("eye", 14)}<span>Hundredfold records when each run starts, ends and how it went. It cannot see that machine's CPU, so the Work page never shows it as measured or enforced.</span></p></section>`;
  const setup = `<section class="w-mc w-mc--setup" aria-label="build-03"><header class="w-mc__h"><h3 class="h-mono w-mc__n">build-03</h3>${chip("Enforced", { icon: ic("shield", 12) })}<span class="h-grow"></span>${chip("Needs a one-off setup", { tone: "warning", icon: ic("alert", 12) })}</header>
${field("How heavy work runs here", select("Held by this machine", "How heavy work runs on build-03", "h-sel--wide"), "Chosen. It starts working once the setup below has been run.")}
<div class="w-setup"><p class="w-setup__t"><b>One step, for this machine's administrator.</b> It needs administrator rights, which Hundredfold never asks for, so someone who has them runs this once on build-03:</p>
<div class="w-code"><code class="h-mono">sudo hundredfold work setup</code>${btn("Copy command", { v: "tertiary", icon: ic("copy", 14) })}</div>
<p class="w-setup__d">It lets Hundredfold set CPU limits for its own work on this machine, and changes nothing else. Until it has run, build-03 is not used; the other machines carry on.</p>
<div class="w-setup__a">${btn("Check again", { v: "secondary", icon: ic("refresh", 14) })}<span class="w-setup__s">${ic("clock", 12)}Last checked 15:02: not set up yet</span></div></div></section>`;
  const machines = state === "off" ? "" : `<section class="h-sset" aria-label="Machines"><h2 class="h-sset__h">Machines</h2><p class="h-sset__d">Each machine chooses how its heavy work runs. Add one with its address; Hundredfold checks it before it is used.</p><div class="w-mcs">${state === "setup" ? enforced("atlas-1", 16, 12) + setup : enforced("atlas-1", 16, 12) + coop + enforced("atlas-2", 8, 6)}</div><div class="w-mcs__add">${btn("Add a machine", { v: "secondary", icon: ic("plus", 14) })}</div></section>`;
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
