import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";
import { settingsTab } from "./pages.mjs";
import { chatScreen } from "./chat.mjs";

// Hero · Advanced: the token saver (spec 020-token-saver).
// What ships first (phases 1 and 2, shorter writing only): ts-measure (the switch cannot be used yet), ts-off (could save), ts-on (has saved),
// ts-early (too early to say), m-ts-off, m-ts-on.
// Only if cutting tool output passes its test (phase 4): ts-cut-off, ts-cut-on, ts-key (no key), ts-limit (limit used up),
// ts-paused (cost more than it saved), ts-chat (a cut result in a chat).
// The main switch works: it goes between off and on.
// Sample figures only. They add up, and they keep the proportions spec 020 expects: about 0.4% of the spend, or 1% with cutting.
const SPEND = "$412";

const X = { saver: '<path d="M4 6h16M4 10.5h10M4 15h13M4 19.5h6"/><path d="m16.5 18 2 2 3-3.5"/>' };
function helpers(ctx) {
  const k = kit(ctx);
  const ic = (name, size = 16, extra = "") => X[name]
    ? `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${X[name]}</svg>`
    : k.ic(name, size, extra);
  return { k, ic };
}

// ---------------------------------------------------------------- the panel with the switch and the figure
const go = (ctx, to) => `onchange="location.href='${ctx.href(to)}'+location.search"`;
const master = (ctx, on, to) => {
  const sw = helpers(ctx).k.sw(on, "Token saver").replace("switch--sm", "switch--lg h-ts-sw");
  return to ? sw.replace('role="switch"', `role="switch" ${go(ctx, to)}`)
    : sw.replace('role="switch"', 'role="switch" disabled aria-describedby="ts-soon"').replace("data-selected", 'data-disabled="true" data-selected');
};
const row = (label, value, { sub = "", tone = "", total = false } = {}) =>
  `<div class="h-ts-row ${total ? "is-total" : ""}"><dt><span>${esc(label)}</span>${sub ? `<span class="h-ts-row__s">${esc(sub)}</span>` : ""}</dt><dd class="h-num ${tone}">${esc(value)}</dd></div>`;
const panel = (ctx, { on, to, lead, figure = "", rows = "", foot = "" }) => `<section class="h-inset h-ts-panel" aria-label="Token saver">
<header class="h-ts-panel__h"><div><h3 class="h-h3">${on ? "On" : "Off"}</h3><p class="h-sub">${lead}</p></div>${master(ctx, on, to)}</header>
${figure}${rows ? `<dl class="h-ts-rows">${rows}</dl>` : ""}${foot ? `<footer class="h-ts-panel__f">${foot}</footer>` : ""}</section>`;
const figure = (big, small) => `<div class="h-ts-fig" role="status"><p class="h-ts-fig__b h-num">${esc(big)}</p><p class="h-sub">${esc(small)}</p></div>`;
const WRITES = "Agents write tersely to each other. They still talk to you normally.";
const CUTS = "Agents write tersely to each other, and long tool output is cut down before they read it. They still talk to you normally.";
const when = t => t.replace("Agents write", "When this is on, agents write");
const KEEPS = "After you turn it off, chats that are already open keep their style until they are next compacted.";
const PRICES = "At list prices. On a subscription this is room in your limits, not money back.";

// Shorter writing alone: 2.7% to 3.4% of $412 is in reach, 8.5% to 44% shorter, less the instruction. See research.md, R3a.
const writingRows = row("What your agents wrote for each other", "$11 to $14", { sub: "From your chats, with every time it was read again" })
  + row("How much shorter it could be", "8.5% to 44%", { sub: "From published tests, not from your chats" })
  + row("The instruction itself", "−$0.60", { sub: "Sent with every request" });
function offPanel(ctx, { locked = false } = {}) {
  return panel(ctx, {
    on: false, to: locked ? "" : ctx.ts.on, lead: locked ? `${when(WRITES)} <span id="ts-soon">You cannot turn it on yet. For now it only works out what it could save.</span>` : when(WRITES),
    figure: figure("Could save about $1.60 a month", `Somewhere from $0.30 to $5.60. That is 0.1% to 1.4% of the ${SPEND} your agents used in the last 30 days.`),
    rows: writingRows,
    foot: `<p class="h-ts-hint">${PRICES}${locked ? "" : ` ${KEEPS}`}</p>`,
  });
}
function onPanel(ctx) {
  return panel(ctx, {
    on: true, to: ctx.ts.off, lead: WRITES,
    figure: figure("Saved about $1.70", `In the last 30 days. That is 0.4% of the ${SPEND} your agents used.`),
    rows: row("Shorter writing", "$2.30", { sub: "Estimated, from $0.30 to $4.30, against chats without it" })
      + row("The instruction itself", "−$0.60", { sub: "Measured" })
      + row("Saved", "$1.70", { total: true }),
    foot: `<p class="h-ts-hint">${PRICES}</p><a class="h-link h-ts-link" href="#">Open in Statistics</a>`,
  });
}
function cutOffPanel(ctx) {
  const { k } = helpers(ctx);
  return panel(ctx, {
    on: false, to: "ts-cut-on", lead: when(CUTS),
    figure: figure("Could save about $4.60 a month", `Somewhere from $2.30 to $9.60. That is 0.6% to 2.3% of the ${SPEND} your agents used in the last 30 days.`),
    rows: row("Shorter writing", "$0.30 to $5.60", { sub: "Estimated from published tests, not from your chats" })
      + row("Cutting long tool output", "$2 to $4", { sub: "Estimated from the size of your agents' tool output" }),
    foot: `<div><p class="h-ts-strong">Get a closer figure</p><p class="h-ts-hint">Sends 20 recent tool results to Anthropic with your API key, for less than $0.05. Nothing is sent until you press it.</p></div>${k.btn("Test on 20 results", { v: "secondary" })}`,
  });
}
const cutOnPanel = ctx => panel(ctx, {
  on: true, to: "ts-cut-off", lead: CUTS,
  figure: figure("Saved about $4.30", `In the last 30 days. That is 1.0% of the ${SPEND} your agents used.`),
  rows: row("Shorter writing", "$2.30", { sub: "Estimated, from $0.30 to $4.30, against chats without it" })
    + row("Tool output cut", "$3.40", { sub: "Measured. 214,000 tokens, read again 54 times on average" })
    + row("The instruction itself", "−$0.60", { sub: "Measured" })
    + row("Cut output that agents asked for again", "−$0.40", { sub: "Measured" })
    + row("The model that does the cutting", "−$0.40", { sub: "Measured" })
    + row("Saved", "$4.30", { total: true }),
  foot: `<p class="h-ts-hint">${PRICES}</p><a class="h-link h-ts-link" href="#">Open in Statistics</a>`,
});

// ---------------------------------------------------------------- the settings under it
const field = (label, ctrl, hint = "") => `<div class="h-frow h-ts-frow"><div class="h-frow__t"><span class="h-frow__l">${label}</span>${hint ? `<span class="h-frow__h">${hint}</span>` : ""}</div><div class="h-frow__c">${ctrl}</div></div>`;
const select = (ic, value, label) => `<div class="select"><button class="select__trigger h-sel h-ts-sel" type="button" aria-label="${esc(label)}: ${esc(value)}"><span class="select__value">${esc(value)}</span><span class="select__indicator">${ic("chevdown", 16)}</span></button></div>`;
const seg = (k, label, items, on) => k.tabs(items.map(l => ({ label: l, selected: l === on })), { label });
// `cut`: the phase 4 settings. "" hides them, as the page does until phase 4. The key is read from the gateway's environment, never typed here.
function options(ctx, { cut = "" } = {}) {
  const { k, ic } = helpers(ctx);
  const ex = (lead, name, what) => `<li class="h-ts-ex">${lead}<span class="h-ts-ex__t"><span class="h-ts-ex__n">${esc(name)}</span><span class="h-ts-hint">${esc(what)}</span></span>${k.btn(`Change the exception for ${name}`, { v: "ghost", only: true, icon: ic("pen", 16) })}</li>`;
  const STATE = { paused: ["Paused", "warning"], key: ["Needs a key", "warning"], limit: ["Limit reached", "warning"] }[cut];
  const cutting = cut ? `${field("Cut long tool output", `${STATE ? k.chip(STATE[0], { tone: STATE[1] }) : ""}${k.sw(cut !== "paused", "Cut long tool output")}`, "Logs, searches and lists. Never failed commands, files or diffs")}
${field("Cutting model", select(ic, "Claude Haiku 5.5", "Cutting model"), "Tool output is sent to Anthropic")}
${field("API key", k.chip(cut === "key" ? "Not found" : "Found", { tone: cut === "key" ? "warning" : "success" }), `Read from <code class="h-ts-code">HUNDREDFOLD_CUTTING_API_KEY</code> on the gateway`)}
${field("Monthly limit", select(ic, "$2", "Monthly limit"), cut === "limit" ? "$2.00 used. Starts again on 1 January" : cut === "key" ? "Nothing used this month" : "$0.40 used this month")}
` : "";
  return `<section class="h-sset" aria-label="What it does"><h3 class="h-sset__sub">What it does</h3><div class="h-inset h-inset--pad">
${field("Writing between agents", seg(k, "Writing between agents", ["Normal", "Short", "Shortest"], "Short"), "Never what they say to you or other people, by chat, voice or message")}
${cutting}${field("Keep measuring", k.sw(true, "Keep measuring"), "1 new chat in 10 runs without it, to compare with")}</div></section>
<section class="h-sset" aria-label="Exceptions"><div class="h-sset__hr"><h3 class="h-sset__sub">Exceptions</h3>${k.btn("Add", { v: "ghost", icon: ic("plus", 14), cls: "h-sset__add" })}</div><ul class="h-inset">
${ex(k.emo("noor", "sm"), "Noor Haddad", cut ? "Normal writing, whole tool output" : "Normal writing")}
${ex(`<span class="h-ts-ex__i">${ic("org", 18)}</span>`, "Platform department", "Shortest writing")}</ul></section>`;
}

// ---------------------------------------------------------------- desktop
function settings(ctx, body, { saved = true } = {}) {
  const { ic } = helpers(ctx);
  const tab = settingsTab(ctx, { title: "Token saver", body: `<div class="h-ts">${body}</div>`, tag: false, saved })
    .replace(/(<li><a class="h-setnav__i[^>]*>(?:(?!<\/li>).)*<span>Engine Fallbacks<\/span><\/a><\/li>)/s, `$1<li><a class="h-setnav__i is-on" href="#" aria-current="page">${ic("saver", 16)}<span>Token saver</span></a></li>`);
  return shell(ctx, { rail: "settings", a1: "settings", focus: 1, label1: "Settings", body1: tab });
}
const desk = ctx => ({ ...ctx, ts: { on: "ts-on", off: "ts-off" } });
const phoneCtx = ctx => ({ ...ctx, ts: { on: "m-ts-on", off: "m-ts-off" } });

const WHY = `<p class="h-ts-hint h-ts-out">Most of what agents use is reading their own conversation again on every step. This cuts what goes into it, so the saving is real but small.</p>`;
const tsMeasure = ctx => settings(ctx, offPanel(ctx, { locked: true }) + WHY, { saved: false });
const tsOff = ctx => settings(ctx, offPanel(ctx) + WHY, { saved: false });
const tsOn = ctx => settings(ctx, onPanel(ctx) + options(ctx));
const tsEarly = ctx => settings(ctx, panel(ctx, {
  on: true, to: "ts-off", lead: WRITES,
  figure: figure("Too early to say", "Turned on 6 days ago. It takes about 5,000 turns before a difference can be told from chance."),
  rows: row("Shorter writing", "Not known yet", { sub: "620 of 5,000 turns so far. At this pace, about 6 more weeks", tone: "h-ts-quiet" })
    + row("The instruction itself", "−$0.12", { sub: "Measured" }),
  foot: `<p class="h-ts-hint">Chats that were already open keep their style until they are next compacted. Changing it now would cost more than it saves.</p>`,
}) + options(ctx));
const tsCutOff = ctx => settings(ctx, cutOffPanel(ctx) + WHY, { saved: false });
const tsCutOn = ctx => settings(ctx, cutOnPanel(ctx) + options(ctx, { cut: "on" }));
const alert = (ctx, title, text, acts) => { const { ic } = helpers(ctx); return `<div class="h-ts-alert" role="status">${ic("warn", 18)}<div><p class="h-ts-strong">${title}</p><p>${text}</p>${acts ? `<div class="h-ts-alert__a">${acts}</div>` : ""}</div></div>`; };
const writingOnly = ctx => onPanel({ ...ctx, ts: { on: "ts-cut-on", off: "ts-cut-off" } });
const tsKey = ctx => settings(ctx, alert(ctx, "Tool output is not being cut", "It needs an API key of its own. Set <code class=\"h-ts-code\">HUNDREDFOLD_CUTTING_API_KEY</code> on the gateway and restart it. No other key is used in its place. Shorter writing is on.")
  + writingOnly(ctx) + options(ctx, { cut: "key" }));
const tsLimit = ctx => settings(ctx, alert(ctx, "The cutting model has used its $2 for this month", "Agents get whole tool output until 1 January, or until you raise the limit. Shorter writing is still on.")
  + panel(ctx, {
    on: true, to: "ts-cut-off", lead: CUTS,
    figure: figure("Saved about $10.00", "In the last 30 days. That is 0.5% of the $2,070 your agents used."),
    rows: row("Shorter writing", "Not known yet", { sub: "The range still includes zero", tone: "h-ts-quiet" })
      + row("Tool output cut", "$17.00", { sub: "Measured" }) + row("The instruction itself", "−$3.00", { sub: "Measured" })
      + row("Cut output that agents asked for again", "−$2.00", { sub: "Measured" }) + row("The model that does the cutting", "−$2.00", { sub: "Measured" })
      + row("Saved", "$10.00", { total: true }),
  }) + options(ctx, { cut: "limit" }));
const tsPaused = ctx => {
  const { k } = helpers(ctx);
  return settings(ctx, alert(ctx, "Cutting tool output is paused", "Agents asked for 4 in 10 of the cuts again, so it was costing more than it saved. It paused itself on Tuesday at 09:12. Shorter writing is still on.",
    `${k.btn("Try again", { v: "secondary" })}${k.btn("Leave it off", { v: "tertiary" })}`)
    + panel(ctx, {
      on: true, to: "ts-cut-off", lead: CUTS,
      figure: figure("Cost about $1.10 more", `In the last 30 days. Your agents used ${SPEND}.`),
      rows: row("Shorter writing", "$1.20", { sub: "Estimated, from $0.20 to $2.20, against chats without it" }) + row("Tool output cut", "$1.20", { sub: "Measured" })
        + row("The instruction itself", "−$0.60", { sub: "Measured" })
        + row("Cut output that agents asked for again", "−$2.40", { sub: "Measured" }) + row("The model that does the cutting", "−$0.50", { sub: "Measured" })
        + row("Saved", "−$1.10", { total: true }),
    }) + options(ctx, { cut: "paused" }));
};

// ---------------------------------------------------------------- a cut result in a chat
function cutCard(ctx) {
  const { k, ic } = helpers(ctx);
  const ln = (n, t) => `<span class="h-ts-ln"><i>${n}</i>${esc(t)}</span>`;
  const gap = (t) => `<button class="h-ts-gap" type="button" aria-expanded="false">${ic("updown", 14)}<span>${esc(t)}</span></button>`;
  return `<div class="card h-ts-card" role="group" aria-label="Used Bash, output cut"><div class="h-toolcard__h"><span class="h-used__ic">${ic("terminal", 16)}</span><span class="h-used__v">Used Bash</span><code class="h-used__t">pnpm test exports</code>${k.chip("292 lines hidden", { tone: "default" })}</div>
<div class="h-ts-out2">${ln(1, "> vitest run src/exports")}${ln(2, "")}${ln(3, " RUN  v4.1.2")}${ln(4, "")}${ln(5, " ✓ src/exports/csv.test.ts > writes the header once")}${gap("292 lines hidden")}${ln(298, " Test Files  14 passed (14)")}${ln(299, "      Tests  287 passed (287)")}${ln(300, "   Start at  16:02:11")}${ln(301, "   Duration  4.31s")}${ln(302, "")}</div>
<p class="h-ts-hint">Kavya read the 10 lines shown. The whole output is kept with the chat.</p></div>`;
}
const tsChat = ctx => {
  let done = false;
  return chatScreen(ctx).replace(/<button class="h-used".*?<\/button>/gs, m => (!done && m.includes("Used Bash") ? (done = true, cutCard(ctx)) : m));
};

// ---------------------------------------------------------------- phone
const phone = (ctx, body) => {
  const { k, ic } = helpers(ctx);
  return `<div class="h-m h-m--ts"><header class="h-ts-mh">${k.btn("Back to Settings", { v: "ghost", only: true, icon: ic("back", 20) })}<h1 class="h-h3">Token saver</h1></header><main class="h-ts h-ts-m">${body}</main>${k.tabBar("more")}</div>`;
};

const css = px(`
.h-ts{display:flex;flex-direction:column;gap:var(--s4);padding-bottom:var(--s5)}
.h-ts .h-inset{flex:none}
.h-ts-panel__h{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--s5);padding:var(--s4) var(--s4) 0}
.h-ts-panel__h .h-sub{max-width:46ch;margin-top:2px}
.h-ts-fig{padding:var(--s5) var(--s4) var(--s4)}
.h-ts-fig__b{font-size:var(--fs-2xl);line-height:2.1rem;font-weight:600;letter-spacing:-.02em;margin-bottom:var(--s1)}
.h-ts-rows{margin:0;padding:0 var(--s4)}
.h-ts-row{display:flex;align-items:baseline;justify-content:space-between;gap:var(--s4);padding:var(--s2) 0;border-top:1px solid var(--separator);font-size:var(--fs-sm)}
.h-ts-row dt{display:flex;flex-direction:column;min-width:0}
.h-ts-row dd{margin:0;white-space:nowrap;font-weight:500}
.h-ts-row__s,.h-ts-hint{font-size:var(--fs-xs);line-height:1.1rem;color:var(--ink-2)}
.h-ts-row.is-total,.h-ts-row.is-total dd,.h-ts-strong{font-weight:600}
.h-ts-row dd.h-ts-quiet{color:var(--ink-2);font-weight:400}
.h-ts-panel__f{display:flex;align-items:center;justify-content:space-between;gap:var(--s4);padding:var(--s3) var(--s4) var(--s4);border-top:1px solid var(--separator);margin-top:var(--s1)}
.h-ts-panel__f .button,.h-ts-link{flex:none;white-space:nowrap}
.h-ts-panel__f .button{background:var(--surface)}
.h-ts-link{font-size:var(--fs-sm);font-weight:500}
.h-ts-strong{font-size:var(--fs-sm)}
.h-ts-code{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.95em;overflow-wrap:anywhere}
.h-ts-sw[data-disabled]{opacity:.5;cursor:not-allowed}
.h-ts-out{max-width:62ch;padding:0 var(--s2)}
.h-ts-sel{min-width:190px;justify-content:space-between}
.h-ts-frow .h-frow__t{max-width:300px}
.h-ts-frow .h-frow__c{gap:var(--s2)}
.h-ts-ex{display:flex;align-items:center;gap:var(--s3);min-height:56px;padding:var(--s2) var(--s3) var(--s2) var(--s4)}
.h-ts-ex+.h-ts-ex{border-top:1px solid var(--separator)}
.h-ts-ex__i{display:inline-flex;color:var(--ink-2)}
.h-ts-ex__t{display:flex;flex-direction:column;flex:1;min-width:0}
.h-ts-ex__n{font-size:var(--fs-sm);font-weight:500}
.h-ts-alert{display:flex;gap:var(--s3);padding:var(--s4);border-radius:var(--r-lg);background:var(--warning-soft);color:var(--foreground);font-size:var(--fs-sm);line-height:1.25rem}
.h-ts-alert__a{display:flex;gap:var(--s2);margin-top:var(--s3)}
.h-ts-alert__a .button{background:var(--surface)}
.h-ts-card{padding:var(--s2) 10px 10px;gap:var(--s2);border-radius:var(--r-lg);box-shadow:none;border:1px solid var(--separator);background:var(--surface)}
.h-ts-out2{display:flex;flex-direction:column;border-radius:var(--r-sm);background:var(--surface-secondary);padding:var(--s2) 0;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11.5px;line-height:1.15rem;overflow:hidden}
.h-ts-ln{display:block;white-space:pre;overflow:hidden;text-overflow:ellipsis;padding:0 var(--s2)}
.h-ts-ln i{display:inline-block;width:30px;margin-right:10px;text-align:right;font-style:normal;color:var(--ink-2)}
.h-ts-gap{display:flex;align-items:center;gap:6px;width:100%;min-height:26px;margin:2px 0;padding:0 var(--s2) 0 14px;border:0;background:var(--default);color:var(--default-foreground);font:500 var(--fs-xs)/1rem Inter,system-ui,sans-serif;cursor:pointer;text-align:left}
.h-m--ts{display:flex;flex-direction:column;height:100%}
.h-ts-mh{display:flex;align-items:center;gap:var(--s1);padding:var(--s2)}
.h-ts-mh .button{width:44px;height:44px}
.h-ts-m{position:relative;flex:1;min-height:0;overflow:auto;padding:var(--s2) var(--s4) 110px}
.h-ts-m .h-ts-panel__h .switch{min-height:44px}
.h-ts-m .h-ts-panel__f{flex-direction:column;align-items:stretch}
.h-ts-m .h-ts-panel__f .button,.h-ts-m .h-ts-link{min-height:44px}
.h-ts-m .h-ts-link{display:inline-flex;align-items:center}
.h-ts-m .h-ts-frow{flex-direction:column;align-items:stretch;gap:var(--s2);padding-top:var(--s3);padding-bottom:var(--s3)}
.h-ts-m .h-ts-frow .h-frow__t{max-width:none}
.h-ts-m .h-ts-frow .h-frow__c{justify-content:flex-start}
.h-ts-m .h-ts-sel,.h-ts-m .tabs__tab,.h-ts-m .h-ts-frow .switch{min-height:44px}
.h-ts-m .h-ts-ex .button{width:44px;height:44px}
.h-ts-m .h-sset__add.button{height:44px;min-height:44px}
`);

// index.mjs only gains lines (other branches edit it too), so these screens carry their own <style>.
const STYLE = `<style>${css}</style>`;
const own = (fn, wrap = desk) => ctx => STYLE + fn(wrap(ctx));
export const screens = {
  "ts-measure": own(tsMeasure),
  "ts-off": own(tsOff),
  "ts-on": own(tsOn),
  "ts-early": own(tsEarly),
  "ts-cut-off": own(tsCutOff),
  "ts-cut-on": own(tsCutOn),
  "ts-key": own(tsKey),
  "ts-limit": own(tsLimit),
  "ts-paused": own(tsPaused),
  "ts-chat": own(tsChat),
  "m-ts-off": own(ctx => phone(ctx, offPanel(ctx)), phoneCtx),
  "m-ts-on": own(ctx => phone(ctx, onPanel(ctx) + options(ctx)), phoneCtx),
};
