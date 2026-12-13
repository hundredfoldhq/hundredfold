import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { shell } from "./shell.mjs";

// Consoles (v4 ask 4): their own rail item and sidebar, like chats. v4.1: a console opens as a tab in the same
// strip as the chats (the shared open-tab set in shell.mjs). An employee's console is read-only with Take over.

// Local icons in the kit's 24px stroke grammar.
const LI = {
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>',
  stopSq: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>',
  clear: '<path d="M5 19h14"/><path d="m8 15 8-10M8.5 9.5l5 4"/>',
  folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5M14 10.5V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.8-2.4L4 14.5a1.5 1.5 0 0 1 2.3-1.9L8 14.5"/>',
  chat: '<path d="M4 5.5h16v10.5H9.5L5.5 19.5V16H4Z"/>',
};
const li = (n, s = 16) => `<svg class="ic ic-${n}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LI[n]}</svg>`;

function parts(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic, btn, emo, P } = k;
  const C = data.consoles;
  const byId = Object.fromEntries(C.sections.flatMap(s => s.rows).map(r => [r.id, r]));

  // ---- status, never colour alone ----
  const status = r => {
    if (r.status === "running") return `<span class="h-con-st h-con-st--run">${k.dot("running")}<span class="h-sr">Running</span></span>`;
    if (r.status === "idle") return `<span class="h-con-st h-con-st--idle">Idle</span>`;
    if (r.status === "exited" && r.code === 0) return `<span class="h-con-st h-con-st--ok" title="Exited with code 0">${ic("done", 14)}<span>Exit 0</span></span>`;
    if (r.status === "exited") return `<span class="h-con-st h-con-st--fail" title="Exited with code ${r.code}">${ic("failed", 14)}<span>Exit ${r.code}</span></span>`;
    return "";
  };
  const lead = r => r.who
    ? emo(r.who, "sm")
    : `<span class="h-con-lead ${r.status === "running" ? "is-running" : ""}" aria-hidden="true">${ic("terminal", 16)}</span>`;
  const row = r => `<a class="h-con-row ${r.active ? "is-active" : ""}" href="${ctx.href("console")}" ${r.active ? 'aria-current="true"' : ""}>${lead(r)}
<span class="h-con-row__b"><span class="h-con-row__t">${esc(r.title)}</span><span class="h-con-row__c h-mono">${esc(r.cmd)}</span></span>
<span class="h-con-row__e">${status(r)}${r.when ? `<span class="h-when">${esc(r.when)}</span>` : r.who ? `<span class="h-con-row__w">${k.first(r.who)}</span>` : ""}</span></a>${r.session ? sub(r) : ""}`;
  // an employee's console: its linked session, and read-only until you take it over
  const sub = r => `<div class="h-con-sub"><a class="h-con-sess" href="${ctx.href("chat")}" title="Linked session">${emo(r.who, "sm")}<span class="h-con-sess__t">Regression fixture for PLT-214</span>${k.dot("running")}</a><span class="h-con-sub__ro">${li("eye", 14)}<span>Read-only</span></span>${btn("Take over", { v: "secondary", cls: "h-con-take" })}</div>`;
  const sidebar = `<aside class="h-list surface h-con-list" aria-label="Consoles">
<div class="h-con-top"><h2 class="h-con-top__t">Consoles</h2>${btn("New console", { v: "secondary", icon: ic("plus", 16), cls: "h-con-new" })}</div>
<div class="h-con-search">${k.search("Search consoles", { label: "Search consoles" })}</div>
<div class="h-list__scroll">${C.sections.map(s => `<section class="h-lsec" aria-label="${s.title}"><h3 class="h-lsec__h"><span>${s.title}</span><span class="h-lsec__c h-num">${s.rows.length}</span></h3>${s.rows.map(row).join("")}</section>`).join("")}</div>
</aside>`;

  // ---- one terminal pane ----
  const LINE = { cmd: "h-con-l--cmd", ok: "h-con-l--ok", err: "h-con-l--err", dim: "h-con-l--dim", plain: "" };
  const output = id => (C.output[id] || []).map(l => `<span class="h-con-l ${LINE[l.t]}">${esc(l.s) || "&#8203;"}</span>`).join("\n");
  const meta = (r, { started, uptime, session = "" }) => `<dl class="h-con-meta" aria-label="Console details">
<div class="h-con-meta__r1"><span class="h-con-chip h-con-chip--state">${k.spinner("accent", "Running")}<span>Running · ${uptime}</span></span>
<div class="h-con-kv" title="Working directory"><dt class="h-sr">Working directory</dt><dd>${li("folder", 14)}<span class="h-mono">${esc(r.cwd)}</span></dd></div>
<span class="h-grow"></span>
<div class="h-con-kv h-con-kv--by"><dt class="h-sr">Started by</dt><dd>${r.who ? emo(r.who, "sm") : `<span class="h-circle h-circle--person" aria-hidden="true">${P.sam.initials}</span>`}<span>${r.who ? `Started by ${k.first(r.who)}` : "Started by you"}${started ? ` · ${started}` : ""}</span></dd></div></div>
<div class="h-con-kv h-con-kv--cmd"><dt class="h-con-kv__k">Command</dt><dd><code class="h-mono">${esc(r.cmd)}</code></dd></div>
${session}</dl>`;

  const k1 = byId.k1, k2 = byId.k2;
  const tools = `<div class="h-con-tools" role="toolbar" aria-label="Console controls">${btn("Clear output", { v: "ghost", only: true, icon: li("clear", 16), cls: "h-tiny" })}${btn("Restart", { v: "ghost", only: true, icon: li("restart", 16), cls: "h-tiny" })}${btn("Stop process", { v: "ghost", only: true, icon: li("stopSq", 16), cls: "h-tiny" })}</div>`;

  const body1 = `${meta(k1, { started: "11:26", uptime: "24m" })}
<div class="h-con-term" tabindex="0" role="log" aria-label="Output of ${esc(k1.title)}">${tools}<pre class="h-con-out">${output("k1")}</pre></div>
<form class="h-con-in" onsubmit="return false"><span class="h-con-in__p h-mono" aria-hidden="true">${esc(k1.cwd)} $</span><input class="h-con-in__f h-mono" type="text" aria-label="Command for ${esc(k1.title)}" placeholder="${esc(C.inputHint)}" autocomplete="off">${k.kbdMod("Control", "⌃", "C")}</form>`;

  return { k, sidebar, body1, output, status, li, byId };
}

export function consoleScreen(ctx) {
  const c = parts(ctx);
  return shell(ctx, { rail: "consoles", sidebar: c.sidebar, a1: "console", focus: 1, body1: c.body1, label1: c.byId.k1.title, cls1: "h-con-pane" });
}

export function mConsoleScreen(ctx) {
  const c = parts(ctx);
  const { k, li } = c;
  const { ic, btn } = k;
  const r = c.byId.k1;
  const key = (label, html, aria) => `<button class="h-mcon-key" type="button" aria-label="${esc(aria)}">${html || `<span>${label}</span>`}</button>`;
  return `<div class="h-m h-mcon">
<header class="h-mnav h-mcon-nav"><a class="h-mcon-back" href="${ctx.href("m-chat")}">${ic("back", 22)}<span>Consoles</span></a>
<div class="h-mcon-title"><h1 class="h-mcon-title__t">${esc(r.title)}</h1><p class="h-mcon-title__s">${k.dot("running")}<span>Running · 24m</span></p></div>
${btn("Console actions", { v: "ghost", only: true, icon: ic("more", 20) })}</header>
<div class="h-mcon-meta"><span class="h-con-kv">${li("folder", 14)}<span class="h-mono">${esc(r.cwd)}</span></span><code class="h-mono h-mcon-cmd">${esc(r.cmd)}</code></div>
<main class="h-mcon-term" tabindex="0" role="log" aria-label="Output of ${esc(r.title)}"><pre class="h-con-out">${c.output("k1")}</pre></main>
<footer class="h-mcon-foot">
<form class="h-mcon-in" onsubmit="return false"><span class="h-mono h-mcon-in__p" aria-hidden="true">$</span><input class="h-con-in__f h-mono" type="text" aria-label="Command" placeholder="Type a command" autocomplete="off">${btn("Run", { v: "primary", only: true, icon: ic("enter", 18), cls: "h-mcon-run" })}</form>
<div class="h-mcon-keys" role="toolbar" aria-label="Terminal keys">${key("Esc", "", "Escape")}${key("Tab", "", "Tab")}${key("Ctrl", "", "Control")}${key("", li("arrowUp", 18), "Up arrow")}${key("", li("arrowDown", 18), "Down arrow")}${key("Ctrl C", "", "Control C: interrupt")}</div>
</footer>
</div>`;
}

export const css = px(String.raw`
/* ============ consoles ============ */
.h-con-list{min-width:0}
.h-con-top{display:flex;align-items:center;gap:var(--s2);padding:var(--s3) var(--s2) var(--s2) var(--s4)}
.h-con-top__t{flex:1;font-size:var(--fs-md);font-weight:600;line-height:1.5rem}
.h-con-new{gap:6px}
.h-con-search{padding:0 var(--s2) var(--s1)}
.h-con-search .search-field{width:100%}
.h-con-row{display:flex;align-items:center;gap:var(--s2);min-height:52px;padding:6px var(--s2) 6px 6px;border-radius:var(--r-md);color:var(--foreground)}
.h-con-row:hover{background:var(--hover)}
.h-con-row.is-active{background:var(--default)}
.h-con-row .avatar--sm.h-av{width:28px;height:28px}
.h-con-row .h-av--emo .avatar__fallback{font-size:.875rem}
.h-con-lead{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:var(--r-sm);background:var(--default);color:var(--ink-2);flex:none;position:relative}
.h-con-row.is-active .h-con-lead{background:var(--surface);color:var(--foreground)}
.h-con-lead.is-running{color:var(--accent-soft-foreground)}
.h-con-row__b{display:flex;flex-direction:column;flex:1;min-width:0}
.h-con-row__t{font-weight:500;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-con-row.is-active .h-con-row__t{font-weight:600}
.h-con-row__c{font-size:var(--fs-xs);line-height:1rem;color:var(--ink-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-con-row__e{display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex:none}
.h-con-row__w{font-size:var(--fs-xs);color:var(--ink-2)}
.h-con-st{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);font-weight:500;white-space:nowrap}
.h-con-st--idle{color:var(--ink-2)}
.h-con-st--ok{color:var(--success-soft-foreground)}
.h-con-st--fail{color:var(--danger-soft-foreground)}
.h-con-row.is-active .h-con-row__c,.h-con-row.is-active .h-con-st--idle{color:var(--default-foreground)}

.h-con-pane{display:flex;flex-direction:column;min-height:0}
.h-con-sub{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:-2px 0 var(--s2) 42px;padding-right:var(--s2)}
.h-con-sub .h-con-sess{max-width:100%}
.h-con-sub__ro{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-con-take{height:28px;min-height:28px}
.h-con-meta{display:flex;flex-direction:column;gap:6px;margin:0;padding:var(--s3) var(--s4) var(--s2);flex:none;min-width:0;font-size:var(--fs-xs);color:var(--ink-2)}
.h-con-meta dd{margin:0;display:inline-flex;align-items:center;gap:6px;min-width:0}
.h-con-meta__r1{display:flex;align-items:center;gap:var(--s3);min-width:0}
.h-con-kv--by{min-width:0}.h-con-kv--by dd>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-con-chip{display:inline-flex;align-items:center;gap:6px;flex:none}
.h-con-chip--state{height:24px;padding:0 10px 0 6px;border-radius:12px;background:var(--accent-soft);color:var(--accent-soft-foreground);font-weight:600}
.h-con-chip--state .h-spin,.h-con-chip--state .h-spin svg{width:14px;height:14px}
.h-con-kv{display:inline-flex;align-items:center;gap:6px;min-width:0;white-space:nowrap}
.h-con-kv .h-mono{font-size:var(--fs-xs);color:var(--foreground)}
.h-con-kv--cmd,.h-con-kv--sess{display:flex;align-items:center;gap:var(--s2);min-width:0}
.h-con-kv--cmd dd{flex:1;min-width:0}
.h-con-kv__k{width:64px;flex:none}
.h-con-kv--cmd code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;padding:3px 8px;border-radius:8px;background:var(--default);color:var(--default-foreground)}
.h-con-kv--by .avatar--sm.h-av,.h-con-kv--by .h-circle{width:20px;height:20px;font-size:10px}
.h-con-kv--by .h-circle--person{font-size:11px;font-weight:600;width:22px;height:22px}
.h-con-kv--by .h-av--emo .avatar__fallback{font-size:.75rem}
.h-con-term{position:relative;flex:1;min-height:0;margin:var(--s1) var(--s3) 0;padding:var(--s3) var(--s4);border-radius:var(--r-lg);background:var(--surface-secondary);overflow:auto}
.h-con-tools{position:sticky;top:0;float:right;display:flex;gap:2px;margin:-4px -8px 0 var(--s2);padding:2px;border-radius:var(--r-md);background:var(--surface-secondary);z-index:1}
.h-con-tools .button{color:var(--ink-2)}
.h-con-out{margin:0;font-family:var(--mono);font-size:var(--fs-xs);line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--foreground)}
.h-con-l--cmd{font-weight:600}
.h-con-l--ok{color:var(--success-soft-foreground)}
.h-con-l--err{color:var(--danger-soft-foreground)}
.h-con-l--dim{color:var(--ink-2)}
.h-con-in{display:flex;align-items:center;gap:var(--s2);margin:var(--s2) var(--s3) var(--s3);padding:0 6px 0 var(--s4);min-height:44px;border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-con-in:focus-within{outline:2px solid var(--focus);outline-offset:2px}
.h-con-in__p{font-size:var(--fs-xs);font-weight:600;color:var(--accent-soft-foreground);white-space:nowrap;flex:none}
.h-con-in__f{flex:1;min-width:0;border:0;background:none;outline:none;font-size:var(--fs-xs);color:var(--foreground);min-height:32px}
.h-con-in__f::placeholder{color:var(--ink-2);font-family:var(--font);font-size:.8125rem}
.h-con-in .h-kbd{flex:none}
.h-con-sess{display:inline-flex;align-items:center;gap:6px;min-width:0;height:30px;padding:0 var(--s2) 0 3px;border-radius:15px;background:var(--default);color:var(--default-foreground);font-weight:500}
.h-con-sess:hover{background:var(--default-hover)}
.h-con-sess .avatar--sm.h-av{width:24px;height:24px}
.h-con-sess .h-av--emo .avatar__fallback{font-size:.75rem;background:var(--surface)}
.h-con-sess__t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;font-size:.8125rem}
.h-con-sess .ic{color:var(--ink-2)}
.h-con-term--ro{display:flex;flex-direction:column;gap:var(--s3)}
.h-con-live{display:flex;align-items:center;gap:6px;font-size:var(--fs-xs);color:var(--ink-2)}
.h-con-live .h-spin,.h-con-live .h-spin svg{width:12px;height:12px}
.h-con-ro{display:flex;align-items:center;gap:var(--s3);margin:var(--s2) var(--s3) var(--s3);padding:6px 6px 6px var(--s4);min-height:44px;border-radius:var(--r-lg);background:var(--warning-soft);color:var(--warning-soft-foreground)}
.h-con-ro>.ic{flex:none}
.h-con-ro__t{display:flex;flex-direction:column;flex:1;min-width:0;line-height:1.25rem}
.h-con-ro__t strong{font-size:.8125rem;font-weight:600;color:var(--foreground)}
.h-con-ro__t span{font-size:var(--fs-xs)}
.h-con-ro .button{flex:none;gap:6px}

/* ============ m-console ============ */
.h-mcon{grid-template-rows:56px auto minmax(0,1fr) auto}
.h-mcon-nav{gap:var(--s1);padding:0 var(--s1)}
.h-mcon-back{display:inline-flex;align-items:center;gap:0;min-height:44px;min-width:44px;padding:0 var(--s2) 0 2px;border-radius:var(--r-md);color:var(--accent-soft-foreground);font-weight:500;flex:none}
.h-mcon-title{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center}
.h-mcon-title__t{font-size:var(--fs-md);font-weight:600;line-height:1.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.h-mcon-title__s{display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-xs);color:var(--ink-2);line-height:1rem}
.h-mcon-nav>.button{margin-left:46px}
.h-mcon-meta{display:flex;flex-direction:column;gap:2px;padding:var(--s1) var(--s4) var(--s2);border-bottom:1px solid var(--separator);font-size:var(--fs-xs);color:var(--ink-2);min-width:0}
.h-mcon-cmd{font-size:var(--fs-xs);color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h-mcon-term{min-height:0;overflow:auto;margin:var(--s3) var(--s3) 0;padding:var(--s3);border-radius:var(--r-lg);background:var(--surface-secondary)}
.h-mcon-term .h-con-out{line-height:1.6}
.h-mcon-foot{display:flex;flex-direction:column;gap:var(--s2);padding:var(--s2) var(--s3) var(--s3)}
.h-mcon-in{display:flex;align-items:center;gap:var(--s2);padding:0 2px 0 var(--s4);min-height:48px;border-radius:24px;background:var(--surface-secondary)}
.h-mcon-in:focus-within{outline:2px solid var(--focus);outline-offset:2px}
.h-mcon-in__p{font-weight:600;color:var(--accent-soft-foreground)}
.h-mcon-in .h-con-in__f{font-size:var(--fs-sm);min-height:44px}
.h-m .h-mcon-run.button--icon-only{border-radius:22px}
.h-mcon-keys{display:grid;grid-template-columns:repeat(5,minmax(0,1fr)) minmax(0,1.6fr);gap:6px}
.h-mcon-key{display:inline-flex;align-items:center;justify-content:center;min-height:44px;border:0;border-radius:var(--r-md);background:var(--default);color:var(--default-foreground);font:inherit;font-family:var(--mono);font-size:var(--fs-sm);font-weight:600;cursor:pointer}
.h-mcon-key:hover{background:var(--default-hover)}
.h-mcon-key:active{background:var(--surface-tertiary)}
`);
