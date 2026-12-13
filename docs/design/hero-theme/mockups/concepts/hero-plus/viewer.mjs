import { kit, esc } from "./kit.mjs";
import { px } from "./style.mjs";
import { chatParts } from "./chat.mjs";
import { shell } from "./shell.mjs";

// The attachment memory-profile.png, drawn from data.viewer.chart. It is a PNG, so it keeps its own
// light paper in both themes, like a real screenshot would.
function chartSvg(V, { cls = "", thumb = false } = {}) {
  const W = 1600, H = 900, L = 150, R = 1540, T = 230, B = 770;
  const x = i => L + (R - L) * i / (V.before.length - 1);
  const y = v => B - (B - T) * v / V.yMax;
  const path = arr => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const grid = [0, 500, 1000, 1500, 2000];
  const label = `${V.title}: before the fix it climbs to ${V.before.at(-1)} MB; after, it stays near ${V.after.at(-1)} MB`;
  return `<svg class="${cls}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" data-decor preserveAspectRatio="xMidYMid meet">
<rect width="${W}" height="${H}" rx="${thumb ? 40 : 0}" fill="#ffffff"/>
${thumb ? "" : `<text x="${L}" y="96" font-family="Inter, sans-serif" font-size="46" font-weight="600" fill="#18181b">${esc(V.title)}</text>
<g font-family="Inter, sans-serif" font-size="34" fill="#52525b"><rect x="${L}" y="128" width="34" height="10" rx="5" fill="#d93036"/><text x="${L + 46}" y="144">Before · load everything</text>
<rect x="${L + 520}" y="128" width="34" height="10" rx="5" fill="#0a6cd9"/><text x="${L + 566}" y="144">After · keyset pages</text></g>`}
${grid.map(g => `<line x1="${L}" x2="${R}" y1="${y(g)}" y2="${y(g)}" stroke="#e4e4e7" stroke-width="2"/>${thumb ? "" : `<text x="${L - 24}" y="${y(g) + 12}" text-anchor="end" font-family="Inter, sans-serif" font-size="32" fill="#71717a">${g}</text>`}`).join("")}
${thumb ? "" : V.before.map((_, i) => `<text x="${x(i)}" y="${B + 54}" text-anchor="middle" font-family="Inter, sans-serif" font-size="32" fill="#71717a">${i * 2}</text>`).join("") + `<text x="${(L + R) / 2}" y="${B + 104}" text-anchor="middle" font-family="Inter, sans-serif" font-size="32" fill="#71717a">${V.xLabel}</text>`}
<path d="${path(V.before)}" fill="none" stroke="#d93036" stroke-width="${thumb ? 22 : 9}" stroke-linejoin="round" stroke-linecap="round"/>
<path d="${path(V.after)}" fill="none" stroke="#0a6cd9" stroke-width="${thumb ? 22 : 9}" stroke-linejoin="round" stroke-linecap="round"/>
${thumb ? "" : `<circle cx="${x(6)}" cy="${y(1900)}" r="14" fill="#d93036"/><text x="${x(6) - 30}" y="${y(1900) - 30}" text-anchor="end" font-family="Inter, sans-serif" font-size="36" font-weight="600" fill="#b42318">1.9 GB peak</text>
<circle cx="${x(6)}" cy="${y(210)}" r="14" fill="#0a6cd9"/><text x="${x(6) - 30}" y="${y(210) - 34}" text-anchor="end" font-family="Inter, sans-serif" font-size="36" font-weight="600" fill="#0757b0">210 MB</text>`}
</svg>`;
}

export const css = px(String.raw`
/* ================= v4: attachment viewer (image tab) ================= */
.h-vchat .h-chead{padding-left:var(--s3);padding-right:var(--s2)}
.h-vchat .h-thread__col{padding-left:var(--s4);padding-right:var(--s4)}
.h-insp-mini{display:inline-flex;margin-left:auto}
.h-view{display:flex;flex-direction:column;flex:1;min-height:0}
.h-vbar{display:flex;align-items:center;gap:var(--s2);min-height:52px;padding:0 var(--s3) 0 var(--s4);border-bottom:1px solid var(--separator);flex:none}
.h-vfile{display:flex;align-items:center;gap:var(--s3);min-width:0;flex:1}
.h-vfile__ic{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:var(--r-md);background:var(--surface-secondary);color:var(--ink-2);flex:none}
.h-vfile__t{display:flex;flex-direction:column;min-width:0}
.h-vfile__n{font-size:.8125rem;font-weight:600;line-height:1.2rem;white-space:nowrap}
.h-vfile__m{font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-vtools{display:flex;align-items:center;gap:2px;flex:none}
.h-vzoom{display:inline-flex;align-items:center;gap:0;padding:2px;border-radius:12px;background:var(--surface-secondary)}
.h-vzoom .button--icon-only{width:30px;min-width:30px;height:30px}
.h-vzoom__v{min-width:52px;text-align:center;font-size:var(--fs-xs);font-weight:600;font-variant-numeric:tabular-nums}
.h-vsep{width:1px;height:20px;background:var(--separator);margin:0 var(--s1)}
.h-vtools .button{gap:6px}
.h-vorigin{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s4);font-size:var(--fs-xs);color:var(--ink-2);flex:none;border-bottom:1px solid var(--separator)}
.h-vorigin strong{color:var(--foreground);font-weight:600}
.h-vorigin .h-tlink{height:24px}
.h-vstage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:var(--s5);background:var(--surface-secondary);position:relative}
.h-vimg{width:100%;height:100%;max-width:100%;filter:drop-shadow(0 1px 2px rgb(0 0 0 / .08)) drop-shadow(0 6px 16px rgb(0 0 0 / .08));border-radius:4px}
.h-vstage__hint{position:absolute;left:var(--s4);bottom:var(--s3);display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:12px;background:var(--surface);font-size:var(--fs-xs);color:var(--ink-2)}
.h-vstrip{display:flex;align-items:center;gap:var(--s3);padding:var(--s3) var(--s4);border-top:1px solid var(--separator);flex:none}
.h-vstrip__k{font-size:var(--fs-xs);font-weight:600;color:var(--ink-2);white-space:nowrap}
.h-vthumb{flex:0 1 auto;display:flex;align-items:center;gap:var(--s2);padding:4px var(--s3) 4px 4px;border:0;border-radius:var(--r-md);background:var(--surface-secondary);font:inherit;color:var(--foreground);cursor:pointer;min-width:0}
.h-vthumb:hover{background:var(--surface-tertiary)}
.h-vthumb.is-on{background:var(--accent-soft);box-shadow:inset 0 0 0 2px var(--accent)}
.h-vthumb__i{display:flex;align-items:center;justify-content:center;width:64px;height:40px;border-radius:6px;background:var(--surface);color:var(--ink-2);overflow:hidden;flex:none}
.h-vthumb__i svg.h-vth{width:64px;height:36px}
.h-vthumb__t{display:flex;flex-direction:column;align-items:flex-start;min-width:0;overflow:hidden}
.h-vthumb__n{font-family:var(--mono);font-size:var(--fs-xs);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.h-vthumb__s{font-size:11px;color:var(--ink-2)}
.h-vthumb.is-on .h-vthumb__n{color:var(--accent-soft-foreground);font-weight:600}
.h-vthumb.is-on .h-vthumb__s{color:var(--accent-soft-foreground)}
.h-vstrip__n{margin-left:auto;font-size:var(--fs-xs);color:var(--ink-2);white-space:nowrap}
/* v4.1: the image tab lives in pane 2 (a third of the work area): two-row toolbar, stacked filmstrip */
.h-pane--view .h-vbar{flex-direction:column;align-items:stretch;gap:6px;padding:var(--s2) var(--s3)}
.h-vbar__r{display:flex;align-items:center;gap:var(--s2);min-width:0}
.h-pane--view .h-vfile{gap:var(--s2)}
.h-pane--view .h-vfile__n{overflow:hidden;text-overflow:ellipsis}
.h-vfile__n--h{font-size:1.125rem;line-height:1.5rem}
.h-pane--view .h-vtools{margin:0 -4px}
.h-pane--view .h-vorigin{flex-wrap:wrap;row-gap:2px;padding:6px var(--s3)}
.h-pane--view .h-vstage{padding:var(--s3)}
.h-pane--view .h-vstage__hint{left:var(--s3);bottom:var(--s2)}
.h-pane--view .h-vstrip{flex-direction:column;align-items:stretch;gap:6px;padding:var(--s2) var(--s3) var(--s3)}
.h-vstrip__h{display:flex;align-items:center}
.h-vstrip__row{display:flex;gap:var(--s2)}
.h-pane--view .h-vthumb{flex:1 1 0}
.h-pane--view .h-vthumb__i{width:48px;height:36px}
.h-pane--view .h-vthumb__i svg.h-vth{width:48px;height:28px}
/* the thing that opened it: the attachment in the chat reads as opened */
.h-uatt{display:flex;justify-content:flex-end}
.h-uatt .h-file{position:relative;background:var(--accent-soft);color:var(--accent-soft-foreground);box-shadow:inset 0 0 0 1.5px var(--accent)}
.h-uatt .h-file .ic,.h-uatt .h-file__s{color:var(--accent-soft-foreground)}
.h-uatt__k{display:inline-flex;align-items:center;gap:4px;margin-left:var(--s2);font-size:11px;font-weight:600}
/* ================= phone: pushed full-screen image ================= */
.h-m--viewer{grid-template-rows:52px auto minmax(0,1fr) auto auto;background:var(--surface)}
.h-mv__nav{display:flex;align-items:center;gap:var(--s1);padding:0 var(--s1)}
.h-mv__nav .h-mback{flex:none}
.h-mv__t{flex:1;min-width:0;text-align:center;padding-right:44px}
.h-mv__n{display:block;font-family:var(--mono);font-size:.8125rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h-mv__m{display:block;font-size:var(--fs-xs);color:var(--ink-2)}
.h-mv__origin{display:flex;align-items:center;gap:var(--s2);padding:0 var(--s4) var(--s2);font-size:var(--fs-xs);color:var(--ink-2)}
.h-mv__stage{display:flex;align-items:center;justify-content:center;padding:var(--s3);background:var(--surface-secondary);min-height:0}
.h-mv__stage .h-vimg{height:auto;max-height:100%}
.h-mv__dots{display:flex;align-items:center;justify-content:center;gap:var(--s2);padding:var(--s2) 0;font-size:var(--fs-xs);color:var(--ink-2)}
.h-mv__dots .h-vthumb{padding:2px;background:none}
.h-mv__dots .h-vthumb__i{width:56px;height:44px;background:var(--surface-secondary)}
.h-mv__dots .h-vthumb.is-on{background:var(--accent-soft)}
.h-mv__bar{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--s2);padding:var(--s2) var(--s3) var(--s4);border-top:1px solid var(--separator)}
.h-mv__btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:56px;border:0;border-radius:var(--r-lg);background:none;font:inherit;font-size:var(--fs-xs);font-weight:500;color:var(--foreground);cursor:pointer}
.h-mv__btn .ic{color:var(--accent-soft-foreground)}
.h-mv__btn:hover{background:var(--hover)}
`);

export function viewerScreen(ctx) {
  const c = chatParts(ctx);
  const { k } = c;
  const { data } = ctx;
  const { ic, btn } = k;
  const V = data.viewer, F = V.file;
  const opened = `<div class="h-uatt"><a class="h-file" href="${ctx.href("viewer")}" aria-current="true" title="Opened in the tab beside the chat">${ic("image", 16)}<span class="h-file__n h-mono">${esc(F.name)}</span><span class="h-file__s h-num">${F.size}</span><span class="h-uatt__k">${ic("split", 12)}Open beside</span></a></div>`;
  // pane 1 is the chat screen's pane 1, a few minutes later: same tab, same inspector; the user has just pasted the attachment
  const body1 = `<div class="h-cpane"><div class="h-thread"><div class="h-chead">${c.todoLinks({ compact: true })}</div><div class="h-thread__scroll h-vchat__scroll"><div class="h-thread__col">${c.earlier({ skipUser: true })}${c.running({ compact: true })}
<div class="h-umsg"><div class="h-bubble">Bram's memory profile from Tuesday is on the Todo, this one:</div></div>${opened}</div></div>
<div class="h-thread__foot">${c.composer()}</div></div>
${c.inspector({ open: ["todos", "model", "window"] })}</div>`;
  const sib = V.siblings;
  const thumb = s => `<button class="h-vthumb ${s.active ? "is-on" : ""}" type="button" ${s.active ? 'aria-current="true"' : ""} aria-label="${esc(s.name)}, ${s.size}"><span class="h-vthumb__i">${s.kind === "image" ? chartSvg(V.chart, { cls: "h-vth", thumb: true }) : ic("file", 20)}</span><span class="h-vthumb__t"><span class="h-vthumb__n">${esc(s.name)}</span><span class="h-vthumb__s h-num">${s.size}${s.kind === "text" ? " · text" : " · PNG"}</span></span></button>`;
  const body2 = `<div class="h-view">
<div class="h-vbar"><div class="h-vbar__r"><div class="h-vfile"><span class="h-vfile__ic">${ic("image", 16)}</span><span class="h-vfile__t"><h1 class="h-vfile__n h-vfile__n--h">${esc(F.name)}</h1><span class="h-vfile__m h-num">${F.size} · ${F.dims}</span></span></div>${btn("Open in Todo", { v: "secondary", icon: ic("listTodo", 14) })}</div>
<div class="h-vtools" role="toolbar" aria-label="Image"><span class="h-vzoom" role="group" aria-label="Zoom">${btn("Zoom out", { v: "ghost", only: true, icon: ic("zoomOut", 16) })}<span class="h-vzoom__v" aria-label="Zoom 24 percent, fitted">24%</span>${btn("Zoom in", { v: "ghost", only: true, icon: ic("zoomIn", 16) })}</span>${btn("Fit", { v: "ghost", icon: ic("fit", 16), attrs: 'aria-pressed="true"' })}<span class="h-grow"></span>${btn("Download", { v: "ghost", only: true, icon: ic("download", 16) })}${btn("Share", { v: "ghost", only: true, icon: ic("share", 16) })}</div></div>
<p class="h-vorigin">${ic("paperclip", 14)}<span>From</span><a class="h-tlink" href="${ctx.href("todo")}">${k.glyph("executing", 14)}<span class="h-tlink__id h-mono">${F.todo}</span></a><span>attached by <strong>Bram</strong> · Dec 10 · opened from Kavya's chat</span></p>
<div class="h-vstage">${chartSvg(V.chart, { cls: "h-vimg" })}<span class="h-vstage__hint">${ic("drag", 12)}Drag to pan · ⌘ scroll to zoom</span></div>
<div class="h-vstrip" role="group" aria-label="PLT-214 attachments"><div class="h-vstrip__h"><span class="h-vstrip__k">Attachments</span><span class="h-vstrip__n h-num">2 of 2</span></div><div class="h-vstrip__row">${sib.map(thumb).join("")}</div></div>
</div>`;
  return shell(ctx, { rail: "chat", sidebar: c.chatList(), a1: "chat", a2: "image", focus: 2, body1, body2, label1: "Nightly export streaming", label2: F.name, cls1: "h-pane--chat h-vchat", cls2: "h-pane--view" });
}

export function mViewerScreen(ctx) {
  const k = kit(ctx);
  const { data } = ctx;
  const { ic } = k;
  const V = data.viewer, F = V.file;
  return `<div class="h-m h-m--viewer">
<header class="h-mv__nav"><a class="h-mback" href="${ctx.href("m-todo")}" aria-label="Back to ${F.todo}">${ic("back", 22)}<span>${F.todo}</span></a><h1 class="h-mv__t"><span class="h-mv__n">${esc(F.name)}</span><span class="h-mv__m h-num">${F.size} · ${F.dims}</span></h1></header>
<p class="h-mv__origin">${ic("paperclip", 14)}<span>Attached by Bram · Dec 10</span></p>
<main class="h-mv__stage">${chartSvg(V.chart, { cls: "h-vimg" })}</main>
<div class="h-mv__dots" role="group" aria-label="Attachments, 2 of 2">${V.siblings.map(s => `<button class="h-vthumb ${s.active ? "is-on" : ""}" type="button" aria-label="${esc(s.name)}" ${s.active ? 'aria-current="true"' : ""}><span class="h-vthumb__i">${s.kind === "image" ? chartSvg(V.chart, { cls: "h-vth", thumb: true }) : ic("file", 20)}</span></button>`).join("")}<span class="h-num">2 of 2</span></div>
<nav class="h-mv__bar" aria-label="Image actions"><button class="h-mv__btn" type="button">${ic("share", 22)}<span>Share</span></button><button class="h-mv__btn" type="button">${ic("download", 22)}<span>Save</span></button><a class="h-mv__btn" href="${ctx.href("m-todo")}">${ic("listTodo", 22)}<span>Open in Todo</span></a></nav>
</div>`;
}
