// Hero v3 kit: small HTML builders over HeroUI's real component classes, laid out like the shipped product.
// HeroUI components are used as shipped; this file only composes them.

export const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Extra icons in the same 24px stroke grammar as the shared set.
const X = {
  dashed: '<circle cx="12" cy="12" r="8.5" stroke-dasharray="3 3"/>',
  progress: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5a4.5 4.5 0 0 1 0 9Z" fill="currentColor"/>',
  review: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5a4.5 4.5 0 1 1-4.5 4.5H12Z" fill="currentColor"/>',
  blocked: '<circle cx="12" cy="12" r="8.5"/><path d="M8.2 12h7.6"/>',
  done: '<circle cx="12" cy="12" r="8.5"/><path d="m8.2 12.4 2.6 2.6 5-5.4"/>',
  failed: '<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
  skipped: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7M13 9l2.5 3-2.5 3"/>',
  retry: '<path d="M4.5 12a7.5 7.5 0 0 1 13.2-4.9L19.5 9"/><path d="M19.5 4.5V9H15"/><path d="M19.5 12a7.5 7.5 0 0 1-13.2 4.9L4.5 15"/><path d="M4.5 19.5V15H9"/>',
  stop: '<path d="M8.3 3.5h7.4l4.8 4.8v7.4l-4.8 4.8H8.3l-4.8-4.8V8.3Z"/><path d="M8.5 12h7"/>',
  square: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
  listTodo: '<rect x="3.5" y="4.5" width="6" height="6" rx="1.5"/><path d="m4.6 16.6 1.6 1.6 2.9-3.2M13 7.5h7.5M13 16.5h7.5"/>',
  listChecks: '<path d="m3.5 6.6 1.8 1.8 3-3.3M3.5 15.6l1.8 1.8 3-3.3M12 7h8.5M12 16h8.5"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8Z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/>',
  pin: '<path d="M9 3.5h6l-1 5.5 3.5 3.5V14h-11v-1.5L10 9Z"/><path d="M12 14v6.5"/>',
  pen: '<path d="M12 20h8"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  route: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5"/>',
  hook: '<path d="M16 5.5V13a5 5 0 0 1-10 0v-1.5"/><path d="m3.5 13.5 2.5-2.5 2.5 2.5"/><circle cx="16" cy="4" r="1.5"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4Z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>',
  redo: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4.5V11h-6.5"/>',
  grip: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  keep: '<path d="M7 3.5h10v17l-5-3.5-5 3.5Z"/>',
  split: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5v15"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  inbox: '<path d="M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5"/><path d="M5.5 5.5h13l2 8v5h-17v-5Z"/>',
  share: '<path d="M12 15V3.5M8 7.5l4-4 4 4"/><path d="M5 12v7.5h14V12"/>',
  comment: '<path d="M4 5.5h16v10.5H9.5L5.5 19.5V16H4Z"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  chevup: '<path d="m6 15 6-6 6 6"/>',
  front: '<path d="M12 19V9M7 13l5-5 5 5M5 4.5h14"/>',
  trash: '<path d="M4.5 7h15M10 4h4M6.5 7l1 13h9l1-13"/>',
  monitor: '<rect x="3" y="4.5" width="18" height="12" rx="2.5"/><path d="M9 20h6M12 16.5V20"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  open: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M18 14v5.5H4.5V6H10"/>',
  detach: '<path d="M9 15 15 9"/><path d="m10.5 6.5 1-1a4.2 4.2 0 0 1 6 6l-1 1M13.5 17.5l-1 1a4.2 4.2 0 0 1-6-6l1-1"/><path d="M4 4l3 3M20 20l-3-3"/>',
  telegram: '<path d="m3.5 11.5 16-7-2.5 15-5-4-3 3 .5-5L17 7.5 8 13Z"/>',
  github: '<path d="M9 19.5c-4 1.2-4-2-5.5-2.5M15 21.5v-3.4a3 3 0 0 0-.8-2.3c2.8-.3 5.8-1.4 5.8-6.2a4.8 4.8 0 0 0-1.3-3.3 4.5 4.5 0 0 0-.1-3.3s-1.1-.3-3.4 1.3a11.8 11.8 0 0 0-6.2 0C6.7 2.7 5.6 3 5.6 3a4.5 4.5 0 0 0-.1 3.3 4.8 4.8 0 0 0-1.3 3.3c0 4.8 3 5.9 5.8 6.2a3 3 0 0 0-.8 2.3v3.4"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  enter: '<path d="M19 5v7a3 3 0 0 1-3 3H5"/><path d="m9 11-4 4 4 4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m20.5 16-5-5L5 19.5"/>',
  bot2: '',
  swap: '<path d="M7 4 3.5 7.5 7 11M3.5 7.5H18M17 13l3.5 3.5L17 20M20.5 16.5H6"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L3.5 8.5"/><path d="M3.5 3.5v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5l1.9-2"/><path d="M20.5 20.5v-5h-5"/>',
  updown: '<path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>',
  splitDown: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 12h17"/>',
  grid4: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5v15M3.5 12h17"/>',
  single: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/>',
  panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  zoomIn: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4M8.5 11h5M11 8.5v5"/>',
  zoomOut: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4M8.5 11h5"/>',
  fit: '<path d="M4 9V4.5h4.5M20 9V4.5h-4.5M4 15v4.5h4.5M20 15v4.5h-4.5"/>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
  history: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/><path d="M12 8v4.5l3 2"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5M14 10.5V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.8-2.4L4 14.5a1.5 1.5 0 0 1 2.3-1.9L8 14.5"/>',
  wand: '<path d="m4 20 10-10M14 4.5v3M19.5 10h-3M17.8 6.2l-2 2M11.5 6.5h-2M17.5 12.5v2"/>',
  coins: '<ellipse cx="9" cy="7" rx="5" ry="2.5"/><path d="M4 7v4c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5V7"/><path d="M10 15.5c.6 1.2 2.5 2 5 2 2.8 0 5-1.1 5-2.5v-4c0-1.2-1.6-2.2-3.8-2.4"/>',
  gauge: '<path d="M4.2 17a8.5 8.5 0 1 1 15.6 0"/><path d="m12 13 3.5-4"/><circle cx="12" cy="13.5" r="1.3" fill="currentColor"/>',
  folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
  sparkle: '<path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.5 6.5l2.5 2.5M15 15l2.5 2.5M17.5 6.5 15 9M9 15l-2.5 2.5"/>',
  moveTo: '<path d="M4 12h12M12 7l5 5-5 5"/><path d="M20 5v14"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h1M10 10h1M14 10h1M18 10h0M7 14h10"/>',
  drag: '<path d="M12 3.5v17M3.5 12h17M12 3.5 9.5 6M12 3.5 14.5 6M12 20.5 9.5 18M12 20.5l2.5-2.5M3.5 12 6 9.5M3.5 12 6 14.5M20.5 12 18 9.5M20.5 12 18 14.5"/>',
  warn: '<path d="M10.3 4.5 2.8 17.6a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.5a2 2 0 0 0-3.4 0Z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
  repeat: '<path d="M17 3.5 20 6.5l-3 3"/><path d="M4 11.5v-1a4 4 0 0 1 4-4h12"/><path d="m7 20.5-3-3 3-3"/><path d="M20 12.5v1a4 4 0 0 1-4 4H4"/>',
  google: '<path d="M20 12.2c0-.6 0-1.1-.1-1.7H12v3.3h4.5a3.9 3.9 0 0 1-1.7 2.5v2.1h2.7c1.6-1.5 2.5-3.6 2.5-6.2Z"/><path d="M12 20.5c2.3 0 4.2-.8 5.5-2.1l-2.7-2.1c-.7.5-1.7.8-2.8.8a5 5 0 0 1-4.7-3.4H4.5v2.1A8.5 8.5 0 0 0 12 20.5Z"/><path d="M7.3 13.7a5 5 0 0 1 0-3.4V8.2H4.5a8.5 8.5 0 0 0 0 7.6Z"/><path d="M12 6.9c1.3 0 2.4.4 3.3 1.3l2.4-2.4A8.5 8.5 0 0 0 4.5 8.2l2.8 2.1A5 5 0 0 1 12 6.9Z"/>',
};
export function mkIcon(base) {
  return (name, size = 16, extra = "") => X[name]
    ? `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${X[name]}</svg>`
    : base(name, size, extra);
}

export function kit(ctx) {
  const { data } = ctx;
  const ic = mkIcon(ctx.icon);
  const P = Object.fromEntries(data.people.map(p => [p.id, p]));
  const D = Object.fromEntries(data.departments.map(d => [d.id, d]));
  const first = id => P[id].name.split(" ")[0];

  // ---- avatars: employees wear their emoji (product content); the operator wears initials ----
  const emo = (id, size = "sm") => P[id].human
    ? `<span class="avatar avatar--${size} avatar--soft h-av" role="img" aria-label="${esc(P[id].name)}"><span class="avatar__fallback avatar__fallback--accent">${P[id].initials}</span></span>`
    : `<span class="avatar avatar--${size} avatar--soft h-av h-av--emo" role="img" aria-label="${esc(P[id].name)}"><span class="avatar__fallback avatar__fallback--default">${data.avatar[id]}</span></span>`;
  // tiny circles (board card row 1, chips)
  const circle = (id, title) => P[id].human
    ? `<span class="h-circle h-circle--person" role="img" aria-label="${esc(title || "Person: " + P[id].name)}" title="${esc(title || "Person: " + P[id].name)}">${P[id].initials}</span>`
    : `<span class="h-circle" role="img" aria-label="${esc(title || "Agent: " + P[id].name)}" title="${esc(title || "Agent: " + P[id].name)}">${data.avatar[id]}</span>`;

  // ---- Todo state (product words) ----
  const ST = {
    backlog: { tone: "muted", icon: "dashed", label: "To do", chip: "default" },
    executing: { tone: "accent", icon: "progress", label: "In progress", chip: "accent" },
    blocked: { tone: "danger", icon: "blocked", label: "Blocked", chip: "danger" },
    in_review: { tone: "warning", icon: "review", label: "In review", chip: "warning" },
    done: { tone: "success", icon: "done", label: "Done", chip: "success" },
  };
  const glyph = (s, size = 16) => `<span class="h-st h-st--${ST[s].tone}" role="img" aria-label="${ST[s].label}" title="${ST[s].label}">${ic(ST[s].icon, size)}</span>`;
  const chip = (label, { tone = "default", soft = true, sm = true, icon = "", cls = "", attrs = "" } = {}) =>
    `<span class="chip ${sm ? "chip--sm" : ""} chip--${tone} ${soft ? "chip--soft" : ""} ${cls}" ${attrs}>${icon}<span class="chip__label">${label}</span></span>`;
  const stateChip = (s, label, sm = true) => chip(label || ST[s].label, { tone: ST[s].chip, icon: ic(ST[s].icon, 12), sm });
  const PRIO = ["Urgent", "High", "Medium", "Low"];
  // priority bars (product glyph): urgent/high strong, medium muted, low first bar only
  const bars = p => `<span class="h-bars h-bars--p${p}" role="img" aria-label="Priority: ${PRIO[p]}" title="Priority: ${PRIO[p]}"><i></i><i></i><i></i></span>`;
  const spinner = (tone = "accent", label = "Running") => `<span class="spinner spinner--sm spinner--${tone} h-spin" role="status" aria-label="${label}"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity=".25" stroke-width="3"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></span>`;

  // ---- chat status dots: shape + colour + hidden text, never colour alone ----
  const DOTS = {
    running: { label: "Running", cls: "run" },
    stalled: { label: "Stalled", cls: "stall" },
    limit: { label: "Usage limit", cls: "limit" },
    error: { label: "Error", cls: "err" },
    background: { label: "Background work", cls: "bg" },
    unread: { label: "Unread", cls: "unread" },
  };
  const dot = st => {
    const d = DOTS[st];
    if (!d) return "";
    const inner = {
      run: '<circle cx="6" cy="6" r="3.5" fill="currentColor"/>',
      stall: '<path d="M4.3 3.2v5.6M7.7 3.2v5.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
      limit: '<path d="M2.5 1.5h7L6 6Z" fill="currentColor"/><path d="M2.5 10.5h7L6 6Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
      err: '<circle cx="6" cy="6" r="4.6" fill="currentColor"/><path d="M6 3.6v2.8" stroke="var(--danger-foreground)" stroke-width="1.4" stroke-linecap="round"/><circle cx="6" cy="8.3" r=".8" fill="var(--danger-foreground)"/>',
      bg: '<circle cx="6" cy="6" r="3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 1.6"/>',
      unread: '<circle cx="6" cy="6" r="3.5" fill="currentColor"/>',
    }[d.cls];
    return `<span class="h-dot h-dot--${d.cls}" role="img" aria-label="${d.label}" title="${d.label}"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">${inner}</svg></span>`;
  };

  const btn = (label, { v = "secondary", sm = true, icon = "", only = false, aria = "", cls = "", attrs = "", trail = "" } = {}) =>
    `<button class="button button--${v} ${sm ? "button--sm" : ""} ${only ? "button--icon-only" : ""} ${cls}" type="button" ${only || aria ? `aria-label="${esc(aria || label)}"` : ""} ${attrs}>${icon}${only ? "" : `<span>${esc(label)}</span>`}${trail}</button>`;
  const kbd = (c, title = "") => `<kbd class="kbd kbd--light h-kbd"${title ? ` title="${esc(title)}"` : ""}><span class="kbd__content">${c}</span></kbd>`;
  const kbdMod = (title, glyph, c) => `<kbd class="kbd kbd--light h-kbd"><abbr class="kbd__abbr" title="${esc(title)}">${glyph}</abbr><span class="kbd__content">${c}</span></kbd>`;
  const tabs = (items, { secondary = false, label = "View", cls = "" } = {}) => `<div class="tabs ${secondary ? "tabs--secondary" : ""} ${cls}" data-orientation="horizontal"><div class="tabs__list-container"><div class="tabs__list" role="tablist" aria-label="${esc(label)}" data-orientation="horizontal">${items.map(it => {
    const sel = it.selected ? ' data-selected="true" aria-selected="true"' : ' aria-selected="false" tabindex="-1"';
    return `<button class="tabs__tab" role="tab" type="button"${sel}>${it.selected ? '<span class="tabs__indicator"></span>' : ""}${it.icon || ""}<span>${esc(it.label)}</span>${it.count != null ? `<span class="h-count">${it.count}</span>` : ""}</button>`;
  }).join("")}</div></div></div>`;
  const sw = (on, label, { visible = false } = {}) => `<label class="switch switch--sm" data-selected="${on}"><input class="h-sr" type="checkbox" role="switch" ${on ? "checked" : ""} ${visible ? "" : `aria-label="${esc(label)}"`}><span class="switch__content"><span class="switch__control"><span class="switch__thumb"></span></span></span>${visible ? `<span class="h-switch__l">${esc(label)}</span>` : ""}</label>`;
  const check = (on, label) => `<label class="checkbox" data-selected="${on}"><input class="h-sr" type="checkbox" ${on ? "checked" : ""}><span class="checkbox__control"><span class="checkbox__indicator">${on ? '<svg data-slot="checkbox-default-indicator--checkmark" viewBox="0 0 17 18" aria-hidden="true"><polyline fill="none" points="1 9 7 14 15 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ""}</span></span><span class="checkbox__content"><span data-slot="label" class="label ${on ? "h-done" : ""}">${esc(label)}</span></span></label>`;
  const meter = (label, pct, { tone = "accent", out = `${pct}%`, hideLabel = false } = {}) => `<div class="meter meter--sm meter--${tone} h-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="${esc(label)}">
${hideLabel ? "" : `<span class="label" data-slot="label">${esc(label)}</span><span class="meter__output">${out}</span>`}<div class="meter__track"><div class="meter__fill" style="width:${pct}%"></div></div></div>`;
  const ring = (pct, size = 20) => {
    const r = 9, c = 2 * Math.PI * r;
    return `<span class="progress-circle progress-circle--sm progress-circle--accent h-ring" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Context ${pct}% used"><svg class="progress-circle__track" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="transform:rotate(-90deg)"><circle class="progress-circle__track-circle" cx="12" cy="12" r="${r}" stroke-width="3"/><circle class="progress-circle__fill-circle" cx="12" cy="12" r="${r}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(2)}"/></svg></span>`;
  };
  const search = (placeholder, { value = "", kb = "", label = "Search", cls = "" } = {}) => `<div class="search-field search-field--secondary ${cls}"><div class="search-field__group">
<span class="search-field__search-icon" data-slot="search-field-search-icon">${ic("search", 16)}</span>
<input class="search-field__input" type="search" placeholder="${esc(placeholder)}" value="${esc(value)}" aria-label="${esc(label)}">${kb ? `<span class="h-kbd-slot">${kbd(kb, "Shortcut")}</span>` : ""}</div></div>`;

  // ---- brand mark ----
  const mark = (size = 32) => `<svg class="h-mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="10" fill="var(--accent)"/><path d="M11 9v14M21 9v14M11 16h10" stroke="var(--accent-foreground)" stroke-width="2.8" stroke-linecap="round" fill="none"/></svg>`;

  // ---- the 56px rail (product order) ----
  const RAILICON = { chat: "chat", consoles: "terminal", calendar: "calendar", todos: "listChecks", notes: "notes", org: "org", cron: "cron", limits: "limits", memory: "brain", dispatch: "route", hooks: "hook", activity: "pulse", skills: "skills", settings: "settings" };
  const rail = (active, { chat = false } = {}) => `<nav class="h-rail" aria-label="Main">
<a class="h-rail__brand" href="${ctx.href("chat")}" aria-label="${chat ? "Hide chats" : data.brand.name}">${mark(32)}<span class="h-rail__pill" aria-hidden="true">${chat ? "Hide chats" : data.brand.name}</span></a>
<ul class="h-rail__list">${data.railV4.map(r => `<li><a class="h-rail__item ${active === r.id ? "is-active" : ""}" href="${r.screen ? ctx.href(r.screen) : "#"}" aria-label="${r.label}" ${active === r.id ? 'aria-current="page"' : ""}>${ic(RAILICON[r.id], 20)}<span class="h-rail__pill" aria-hidden="true">${r.label}</span></a></li>`).join("")}</ul>
</nav>`;

  // status bar, bottom right of every page except Chat
  const statusBar = () => `<div class="h-statusbar" role="group" aria-label="Workspace and theme">
<button class="button button--ghost button--sm h-sbtn" type="button" aria-label="Workspace: ${esc(data.settingsV3.branding.company)}, online"><span class="h-online" aria-hidden="true"></span><span>${esc(data.settingsV3.branding.company)}</span>${ic("chevdown", 14)}</button>
<button class="button button--ghost button--sm h-sbtn" type="button" aria-label="Theme: System. Switch to Dark">${ic("monitor", 16)}<span>System</span></button>
</div>`;

  // a page: rail on the canvas, one inset surface panel, the status bar in the panel's foot
  const page = (active, body, { cls = "", status = true } = {}) => `<div class="h-app">${rail(active)}<main class="h-panel surface ${cls}">${body}${status ? `<footer class="h-foot">${statusBar()}</footer>` : ""}</main></div>`;
  const largeTitle = (title, { sub = "", actions = "", after = "" } = {}) => `<header class="h-pagehead"><div class="h-pagehead__t"><h1 class="h-h1">${title}</h1>${after}${sub ? `<p class="h-sub">${sub}</p>` : ""}</div><div class="h-pagehead__a">${actions}</div></header>`;

  // ---- the product's 4-row board card ----
  const todoCard = (t, { mobile = false } = {}) => {
    const lead = t.blockedOn ? `<p class="h-stoplead">${ic("stop", 14)}<span>${esc(t.blockedOn)}</span></p>` : "";
    const person = data.todoPerson[t.id];
    const circles = `${person ? circle(person) : ""}${t.assignee ? circle(t.assignee) : `<span class="h-circle h-circle--none" role="img" aria-label="No agent" title="No agent">${ic("user", 12)}</span>`}`;
    const labels = t.labels.map(l => `<span class="h-label"><i aria-hidden="true" class="h-label__dot h-label__dot--${l}"></i>${esc(l)}</span>`).join("");
    const roll = t.sub ? `<button class="h-roll" type="button" aria-expanded="false" aria-label="${t.sub[0]} of ${t.sub[1]} sub-tasks done, expand">${ic("chevron", 12)}${t.sub[0]}/${t.sub[1]}</button>` : "";
    const cost = data.todoCost[t.id];
    const title = t.id === data.todoDetail.id ? `<a class="h-card__a" href="${ctx.href(mobile ? "m-todo" : "todo")}">${esc(t.title)}</a>` : esc(t.title);
    const sd = data.scheduledDispatch[t.id];
    const clock = sd ? `<span class="h-startchip" title="Dispatches ${esc(sd.atLong)} · set by ${esc(sd.by)}">${ic("clock", 12)}<span>Starts ${esc(sd.at)}</span></span>` : "";
    return `<article class="h-card ${t.blockedOn ? "is-blocked" : ""}" aria-label="${esc(t.id + " " + t.title)}">${lead}
<div class="h-card__r1"><span class="h-id">${t.id}</span><span class="h-card__who">${circles}</span></div>
<div class="h-card__r2">${glyph(t.status, 16)}<h3 class="h-card__t">${title}</h3></div>
<div class="h-card__r3">${bars(t.priority)}${labels}${roll}</div>
<div class="h-card__r4">${clock}<span class="h-num">${cost || ""}</span><span class="h-grow"></span>${t.due ? `<span class="h-due">${ic("calendar", 14)}${t.due}</span>` : ""}</div>
</article>`;
  };

  // ---- mobile chrome ----
  // phone tab bar (v4): Chat, Todos, Calendar, More. "More" stands in for the More sheet and opens m-console.
  const MTABICON = { chat: "chat", todos: "listChecks", calendar: "calendar", more: "menu" };
  const MTABSCREEN = { more: "m-console" };
  const tabBar = active => `<nav class="h-mtabs" aria-label="Main">${data.mobileTabsV4.map(t => { const scr = t.screen || MTABSCREEN[t.id]; return `<a class="h-mtab ${active === t.id ? "is-active" : ""}" href="${scr ? ctx.href(scr) : "#"}" aria-label="${t.label}" ${active === t.id ? 'aria-current="page"' : ""}>${ic(MTABICON[t.id], 24)}</a>`; }).join("")}</nav>`;

  // ================= v4 signature: the pane tab system =================
  // A tab: { kind, title, who, status: running|unread|failed|exited|idle, unread: n, pinned, preview, active, group }
  // Groups are tabs that belong to one Todo, drawn as a tinted run with the Todo id as its label.
  const TKIND = { calendar: "calendar", todos: "listChecks", file: "file", todo: "listTodo", "todo-board": "layers", "new": "pen", subagent: "bot", image: "image", console: "terminal", log: "file" };
  const tabLead = t => {
    if (t.kind === "chat") return `<span class="h-tl h-tl--emo ${t.status === "running" ? "is-running" : ""}" aria-hidden="true"><span class="h-tl__e">${data.avatar[t.who]}</span></span>`;
    if (t.kind === "console") return `<span class="h-tl ${t.status === "running" ? "is-running" : ""}" aria-hidden="true">${ic("terminal", 16)}</span>`;
    return `<span class="h-tl" aria-hidden="true">${ic(TKIND[t.kind] || "file", 16)}</span>`;
  };
  const tabState = t => {
    if (t.status === "running") return `<span class="h-sr">, running</span>`;
    if (t.status === "failed") return `<span class="h-tstate h-tstate--failed" role="img" aria-label="Failed" title="Failed">${ic("failed", 14)}</span>`;
    if (t.status === "exited") return `<span class="h-tcode" role="img" aria-label="Exited with code ${t.code}" title="Exited with code ${t.code}">${ic("failed", 12)}<span aria-hidden="true">Exit ${t.code}</span></span>`;
    return "";
  };
  const tab = (t, { focused = false, hover = false } = {}) => {
    const mono = t.kind === "file" || t.kind === "todo" || t.kind === "log" || t.kind === "image";
    const label = `${t.title}${t.pinned ? " (pinned)" : ""}${t.preview ? " (preview)" : ""}`;
    const unread = t.unread ? `<span class="h-tbadge" role="img" aria-label="${t.unread} unread" title="${t.unread} unread">${t.unread}</span>` : "";
    // v4.1: a tab is a link to its screen when the mock-up has one (href), so clicking through keeps the same strip
    const open = (cls, attrs) => t.href ? `<a class="${cls}" role="tab" href="${t.href}" aria-selected="${!!t.active}" ${attrs}>` : `<button class="${cls}" role="tab" type="button" aria-selected="${!!t.active}" ${attrs}>`;
    const close = t.href ? "</a>" : "</button>";
    const end = `<button class="h-tab__x" type="button" aria-label="Close ${esc(t.title)}" tabindex="${t.active ? 0 : -1}">${ic("x", 14)}</button>`;
    // app tabs (Todos board, Calendar, Settings, Org, Cron, Limits): icon only until active, then icon + name
    if (t.kind === "app") return `<div class="h-tab h-tab--app ${t.active ? "is-active" : ""} ${t.active && focused ? "is-focus" : ""}" ${t.active ? "" : `title="${esc(t.title)}"`}>${open("h-tab__main", t.active ? "" : `aria-label="${esc(t.title)}"`)}<span class="h-tl" aria-hidden="true">${ic(t.icon, 16)}</span>${t.active ? `<span class="h-tab__t">${esc(t.title)}</span>` : ""}${close}${t.active ? end : ""}</div>`;
    if (t.pinned) return `<div class="h-tab h-tab--pinned ${t.active ? "is-active" : ""}" title="${esc(t.title)} · pinned">${open("h-tab__main", `aria-label="${esc(label)}"`)}${tabLead(t)}${ic("pin", 10, 'class="ic h-tab__pinmark"')}${close}</div>`;
    return `<div class="h-tab h-tab--${t.kind} ${t.active ? "is-active" : ""} ${t.active && focused ? "is-focus" : ""} ${t.preview ? "is-preview" : ""} ${hover ? "is-hover" : ""} ${t.status === "failed" || t.status === "exited" ? "is-failed" : ""} ${t.unread ? "is-unread" : ""}">${open("h-tab__main", t.preview ? `title="${esc(t.title)} · preview tab: double-click to keep"` : `title="${esc(t.title)}"`)}${tabLead(t)}<span class="h-tab__t ${mono ? "h-mono" : ""}">${esc(t.title)}</span>${tabState(t)}${unread}${close}${end}</div>`;
  };
  const GROUPTONE = { blue: "blue", green: "green", violet: "violet", amber: "amber" };
  // When the group's own Todo tab is open, that tab IS the group's label (one pill, not two "PLT-214"s).
  const group = (g, tabsHtml, head = null) => `<div class="h-tgroup h-tgroup--${GROUPTONE[g.tone] || "blue"}" role="group" aria-label="Tab group ${esc(g.label)}">${head
    ? `<div class="h-tgroup__head ${head.active ? "is-active" : ""} ${head.active && head.focused ? "is-focus" : ""}">${head.href ? `<a class="h-tgroup__l" role="tab" href="${head.href}" aria-selected="${!!head.active}" title="${esc(g.title || g.label)}">` : `<button class="h-tgroup__l" role="tab" type="button" aria-selected="${!!head.active}" title="${esc(g.title || g.label)}">`}${ic("listTodo", 14)}<span class="h-mono">${esc(g.label)}</span>${head.href ? "</a>" : "</button>"}<button class="h-tab__x" type="button" aria-label="Close ${esc(g.label)}" tabindex="-1">${ic("x", 14)}</button></div>`
    : `<button class="h-tgroup__l" type="button" aria-expanded="true" title="${esc(g.title || g.label)}: open the Todo, or collapse the group"><span class="h-mono">${esc(g.label)}</span></button>`}${tabsHtml}</div>`;
  // strip(p): p = { tabs, focused, groups:{key:{label,tone,title}}, more, back, status, hoverAt, menu }
  const strip = (p, { status = "", menu = "", extra = "", back = true, layout = !!p.focused, add = !!p.focused, session = true } = {}) => {
    const out = []; let i = 0;
    while (i < p.tabs.length) {
      const t = p.tabs[i];
      if (t.group && p.groups && p.groups[t.group]) {
        const run = []; let head = null;
        while (i < p.tabs.length && p.tabs[i].group === t.group) { const x = p.tabs[i]; if (x.kind === "todo" && x.title === p.groups[t.group].label) head = { active: x.active, focused: p.focused, href: x.href }; else run.push(tab(x, { focused: p.focused, hover: p.hoverAt === x.title })); i++; }
        out.push(group(p.groups[t.group], run.join(""), head));
      } else { out.push(tab(t, { focused: p.focused, hover: p.hoverAt === t.title })); i++; }
    }
    const more = p.more ? `<button class="h-tmore ${p.moreOpen ? "is-open" : ""}" type="button" aria-haspopup="dialog" aria-expanded="${!!p.moreOpen}" aria-label="${p.more} more tabs: quick switcher, Control Tab" title="Quick switcher (⌃Tab)">+${p.more}${ic("chevdown", 12)}</button>` : "";
    return `<div class="h-panebar ${p.focused ? "is-focused" : ""}">
${back ? btn("Back", { v: "ghost", only: true, icon: ic("back", 16), cls: "h-back" }) : ""}
<div class="h-strip" role="tablist" aria-label="Tabs">${out.join("")}${add ? `<button class="h-tadd" type="button" aria-label="New tab" title="New tab (⌘T)">${ic("plus", 16)}</button>` : ""}</div>
${more}<span class="h-grow"></span>${extra}${layout ? `<button class="h-pbtn ${p.layoutOpen ? "is-open" : ""}" type="button" aria-haspopup="menu" aria-expanded="${!!p.layoutOpen}" aria-label="Layout: split and snap" title="Layout">${ic("grid4", 16)}</button>` : ""}${session ? `<button class="h-pbtn" type="button" aria-haspopup="menu" aria-label="Session menu">${ic("more", 16)}</button>` : ""}${status ? `<span class="h-panebar__st">${status}</span>` : ""}${menu}</div>`;
  };
  // the layout / snap menu
  const layoutMenu = () => `<div class="h-lmenu popover" role="menu" aria-label="Layout"><div class="popover__dialog">
<p class="h-lmenu__h">Layout</p>
<div class="h-lmenu__grid">${[["single", "Single"], ["split", "Split right"], ["splitDown", "Split down"], ["grid4", "2 × 2"]].map(([i, l], n) => `<button class="h-lmenu__opt ${n === 1 ? "is-on" : ""}" role="menuitemradio" aria-checked="${n === 1}" type="button">${ic(i, 28)}<span>${l}</span></button>`).join("")}</div>
<div class="h-lmenu__sep" role="separator"></div>
<button class="h-lmenu__row" role="menuitem" type="button">${ic("moveTo", 16)}<span>Move tab to new pane</span>${kbdMod("Command Shift", "⌘⇧", "\\")}</button>
<button class="h-lmenu__row" role="menuitem" type="button">${ic("x", 16)}<span>Close all tabs</span></button></div></div>`;

  return { tab, strip, group, layoutMenu, tabLead, ic, P, D, first, emo, circle, ST, glyph, chip, stateChip, PRIO, bars, spinner, dot, btn, kbd, kbdMod, tabs, sw, check, meter, ring, search, mark, rail, statusBar, page, largeTitle, todoCard, tabBar };
}
