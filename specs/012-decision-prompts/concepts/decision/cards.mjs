// The decision card, three variants (A rows, B buttons, C compact) in five states
// (open, answered, withdrawn, stale = answered and refused a second click, readonly = open, not answerable by this person).
// Built only from Hero's shared primitives (button, chip, input, alert) and tokens; layout lives in css.mjs.
import { esc } from "../../../../docs/design/hero-theme/mockups/concepts/hero-plus/kit.mjs";
import { MAIN } from "./sample.mjs";

// A few icons in the shared 24px stroke grammar that the sample set does not have.
export const EXTRA = {
  fork: '<path d="M12 20.5v-7"/><path d="M12 13.5c0-3.5-6-3-6-7.5"/><path d="M12 13.5c0-3.5 6-3 6-7.5"/><path d="m3.8 7.2 2.2-3 2.2 3"/><path d="m15.8 7.2 2.2-3 2.2 3"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9Z"/>',
  wave: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>',
  hangup: '<path d="M3.5 14.5c5-4.5 12-4.5 17 0l-1.8 3.2-3.4-1.4v-2.4a10 10 0 0 0-6.6 0v2.4l-3.4 1.4Z"/>',
  quote: '<path d="M7 7.5h4v4.5a4 4 0 0 1-4 4M14 7.5h4v4.5a4 4 0 0 1-4 4"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>',
};

let uid = 0;
export function makeCards(ctx, k, icx) {
  const { ic, chip, P } = k;
  const first = id => P[id].name.split(" ")[0];
  const I = (name, size = 16, extra = "") => (EXTRA[name]
    ? `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${EXTRA[name]}</svg>`
    : ic(name, size, extra));

  const STATE = {
    open: ["Waiting for you", "warning", "clock"],
    answered: ["Answered", "success", "done"],
    stale: ["Answered", "success", "done"],
    withdrawn: ["Withdrawn", "default", "ban"],
    readonly: ["Waiting on Sam", "warning", "clock"],
  };
  const stateChip = s => chip(STATE[s][0], { tone: STATE[s][1], icon: I(STATE[s][2], 12) });
  const recChip = () => chip("Recommended", { tone: "accent", icon: I("star", 12) });

  const num = (n, cls = "") => `<span class="dp__num ${cls}" aria-hidden="true">${n}</span>`;
  const optLabel = (dec, i) => `${esc(dec.options[i].label)}`;
  const aria = (dec, i) => `Choose option ${i + 1}: ${dec.options[i].label}${dec.rec === i ? ", recommended" : ""}`;

  // ---------------------------------------------------------------- header, by surface
  const head = (o, dec) => {
    const st = stateChip(o.state);
    const who = first(dec.asker);
    if (o.head === "todo") {
      const hint = { open: `Blocks ${dec.todo} until answered`, readonly: `Blocks ${dec.todo} until answered`, answered: `${dec.todo} is back in progress`, stale: `${dec.todo} is back in progress`, withdrawn: `${dec.todo} is back in progress` }[o.state];
      return `<header class="dp__head">${st}<span class="dp__hint">${hint}</span></header>`;
    }
    if (o.head === "needs") {
      const t = ctx.data.todos.find(x => x.id === dec.todo);
      return `<header class="dp__todo">${k.glyph("blocked", 16)}<span class="dp__ttl" title="${esc(t.title)}">${esc(t.title)}</span><span class="h-id">${t.id}</span></header>
<header class="dp__head">${k.emo(dec.asker, "sm")}<p class="dp__by"><strong>${who}</strong> asked<span class="dp__by-x"> for a decision</span><span class="h-when"> · ${dec.askedAgo}</span></p>${st}</header>`;
    }
    return `<header class="dp__head"><span class="dp__mark">${I("fork", 16)}</span><p class="dp__by"><strong>${who}</strong> asked<span class="dp__by-x"> for a decision</span><span class="h-when"> · ${dec.asked}</span></p>${st}</header>`;
  };

  // ---------------------------------------------------------------- the "Other" box (every open variant)
  const other = (o) => {
    const id = `dp-o${++uid}`;
    return `<form class="dp__other" onsubmit="return false"><label class="h-sr" for="${id}">Other answer</label><input id="${id}" class="input input--full-width" type="text" placeholder="Other answer…" autocomplete="off"><button class="button button--secondary button--sm dp__send" type="button">${I("send", 14)}<span>Send</span></button></form>`;
  };
  const foot = (dec) => `<p class="dp__foot">${I("info", 14)}<span>The first answer counts. ${first(dec.asker)} continues as soon as you answer.</span></p>`;
  const openLink = () => `<a class="h-link dp__open" href="${ctx.href("todo")}">Open Todo</a>`;

  // ---------------------------------------------------------------- result lines
  const resultLine = (o, dec) => {
    const a = o.answer || dec.answer;
    const via = o.via ? `<span class="dp__via"> · from ${o.via}</span>` : "";
    return `<p class="dp__result"><span class="h-st h-st--success">${ic("done", 16)}</span><span><strong>Answered: ${esc(dec.options[a.idx].label)}</strong>, by ${a.by}, at ${a.at}${via}</span></p>`;
  };
  const withdrawnLine = (dec) => `<p class="dp__result dp__result--wd"><span class="h-st h-st--muted">${I("ban", 16)}</span><span><strong>This decision was withdrawn by the agent</strong>, at ${dec.withdrawn.at}${dec.withdrawn.why ? `<span class="dp__why">${esc(dec.withdrawn.why)}</span>` : ""}</span></p>`;
  const refusal = (o, dec) => {
    const a = dec.answer, t = dec.options[o.tried];
    return `<div class="alert alert--warning dp__alert" role="status"><span class="alert__indicator">${I("warn", 16)}</span><div class="alert__content"><p class="alert__title">Already answered</p><p class="alert__description">${esc(dec.options[a.idx].label)}, by ${a.by}, at ${a.at}. Your choice, ${esc(t.label)}, was not sent.</p></div></div>`;
  };
  const readonlyNote = () => `<div class="alert alert--default dp__alert" role="note"><span class="alert__indicator">${I("lock", 16)}</span><div class="alert__content"><p class="alert__title">You can read this, but not answer it</p><p class="alert__description">Only the operator and owners of the Platform board can answer a decision. Ask Sam Okafor, or an owner of the board.</p></div></div>`;

  // a plain numbered list (readonly, and the withdrawn/answered record in B and C)
  const staticList = (dec, chosen = -1, detail = true) => `<ol class="dp__static" aria-label="Options">${dec.options.map((x, i) => `<li class="${i === chosen ? "is-chosen" : ""}">${i === chosen ? `<span class="dp__num dp__num--ok" aria-hidden="true">${ic("check", 14)}</span>` : num(i + 1)}<span class="dp__stxt"><span class="dp__slab">${esc(x.label)}${i === dec.rec ? ` ${recChip()}` : ""}${i === chosen ? ` ${chip("Chosen", { tone: "success", icon: "" })}` : ""}</span>${detail && x.detail ? `<span class="dp__sdet">${esc(x.detail)}</span>` : ""}</span></li>`).join("")}</ol>`;

  // ---------------------------------------------------------------- variant bodies (open)
  const A = (dec) => `<ul class="dpA__list" aria-label="Options">${dec.options.map((x, i) => `<li><button class="dpA__opt ${dec.rec === i ? "is-rec" : ""}" type="button" aria-label="${esc(aria(dec, i))}">${num(i + 1)}<span class="dpA__txt"><span class="dpA__lab">${esc(x.label)}</span>${x.detail ? `<span class="dpA__det">${esc(x.detail)}</span>` : ""}</span>${dec.rec === i ? `<span class="dpA__chip">${recChip()}</span>` : ""}<span class="dpA__chev">${I("chevron", 16)}</span></button></li>`).join("")}</ul>`;
  const B = (dec) => `<div class="dpB__grid" role="group" aria-label="Options">${dec.options.map((x, i) => `<div class="dpB__cell ${dec.rec === i ? "is-rec" : ""}"><span class="dpB__flag">${dec.rec === i ? recChip() : ""}</span><button class="button ${dec.rec === i ? "button--primary" : "button--secondary"} dpB__btn" type="button" aria-label="${esc(aria(dec, i))}">${num(i + 1, dec.rec === i ? "dp__num--on" : "")}<span>${esc(x.label)}</span></button>${x.detail ? `<p class="dpB__det">${esc(x.detail)}</p>` : ""}</div>`).join("")}</div>`;
  const Cquick = (dec) => {
    const r = dec.options[dec.rec];
    return `<div class="dpC__quick"><p class="dpC__rec">${recChip()}<span class="dpC__reclab">${num(dec.rec + 1)}<strong>${esc(r.label)}</strong></span>${r.detail ? `<span class="dpC__recdet">${esc(r.detail)}</span>` : ""}</p>
<div class="dpC__acts"><button class="button button--primary button--sm" type="button" aria-label="${esc(aria(dec, dec.rec))}">${I("check", 14)}<span>Choose recommended</span></button><button class="button button--secondary button--sm dpC__more" type="button" aria-expanded="false" aria-label="Show all ${dec.options.length} options">${I("chevdown", 14)}<span>All ${dec.options.length} options</span></button></div></div>`;
  };
  const Clist = (dec) => `<ul class="dpC__list" aria-label="Options">${dec.options.map((x, i) => `<li><button class="dpC__opt" type="button" aria-label="${esc(aria(dec, i))}">${num(i + 1)}<span class="dpC__txt"><strong>${esc(x.label)}</strong>${x.detail ? `<span class="dpC__det">${esc(x.detail)}</span>` : ""}</span>${dec.rec === i ? `<span class="dpC__chip">${recChip()}</span>` : ""}</button></li>`).join("")}</ul>`;

  // ---------------------------------------------------------------- resolved bodies
  const resolvedBody = (o, dec) => {
    const a = o.answer || dec.answer;
    const line = resultLine(o, dec);
    if (o.v === "A") return `${line}${staticList(dec, a.idx, false)}`;
    if (o.v === "B") return `${line}<p class="dp__others"><span>Not chosen:</span> ${dec.options.map((x, i) => i === a.idx ? "" : `<span class="dp__oth">${esc(x.label)}</span>`).join("")}</p>`;
    return `${line}<button class="dpC__toggle" type="button" aria-expanded="false">${I("chevdown", 14)}<span>Show the ${dec.options.length} options</span></button>`;
  };

  // ---------------------------------------------------------------- the card
  function card(o) {
    const dec = o.dec || MAIN;
    const m = { v: "A", state: "open", head: "chat", mobile: false, expanded: true, ...o, dec };
    const cls = `dp dp--${m.v} dp--${m.state} dp--${m.head} ${m.mobile ? "dp--m" : ""}`;
    const label = `Decision from ${first(dec.asker)}: ${dec.question}. ${STATE[m.state][0]}.`;
    const hl = m.head === "needs" ? 3 : 2; // the Needs-you list has its own h2 ("Blocked"); every other screen has only the page h1 above the card
    const q = `<h${hl} class="dp__q ${m.state === "withdrawn" ? "is-dim" : ""}">${esc(dec.question)}</h${hl}>`;
    const ctxLine = dec.context && (m.state === "open" || m.state === "readonly") ? `<p class="dp__ctx">${esc(dec.context)}</p>` : "";
    let body = "";
    if (m.state === "open") {
      if (m.v === "A") body = `${A(dec)}${dec.other ? other(m) : ""}`;
      else if (m.v === "B") body = `${B(dec)}${dec.other ? other(m) : ""}`;
      else body = m.expanded ? `${Clist(dec)}${dec.other ? other(m) : ""}` : `${Cquick(dec)}`;
      body += `<div class="dp__end">${foot(dec)}${m.v === "C" && m.expanded ? `<button class="dpC__toggle" type="button" aria-expanded="true">${I("chevup", 14)}<span>Show less</span></button>` : ""}${m.head === "needs" ? openLink() : ""}</div>`;
    } else if (m.state === "readonly") {
      body = `${staticList(dec)}${readonlyNote()}`;
    } else if (m.state === "answered") {
      body = resolvedBody(m, dec);
    } else if (m.state === "stale") {
      body = `${refusal(m, dec)}${resultLine(m, dec)}`;
    } else if (m.state === "withdrawn") {
      body = withdrawnLine(dec);
    }
    return `<article class="${cls}" role="group" aria-label="${esc(label)}" data-state="${m.state}" data-variant="${m.v}">${head(m, dec)}${q}${ctxLine}${body}</article>`;
  }

  return { card, I, recChip, stateChip, num };
}
