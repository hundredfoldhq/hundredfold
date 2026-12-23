import { css as heroCss } from "./hero-css.mjs";
import { css as baseCss } from "./css.mjs";
import { css as phoneCss } from "./phone-css.mjs";
import { cssA, desktopA, phoneA } from "./a.mjs";
import { cssB, desktopB, phoneB, movedB } from "./b.mjs";
import { cssC, cssC2, cssC3, desktopC, phoneC } from "./c.mjs";
import { settingsWork, cssS, cssS2 } from "./settings.mjs";
import { BUSY, QUIET } from "./sample.mjs";

// every concept shows the same six screens; settings is one set shared by all three
export const SIX = ["busy-desktop", "busy-phone", "quiet-desktop", "quiet-phone", "grant-desktop", "grant-phone"];

export const VARIANTS = [
  {
    id: "a", name: "A · Hosts first", screens: SIX, open: "G-4821",
    line: "Work is its own page. One panel per machine: the CPU line over time, the grants as bars under it on the same time axis, then that machine's queue.",
    pros: "The question \"how busy is this machine, and was it earlier\" is answered per machine with nothing to decode. A host that is only asked, not enforced, simply has a different panel, so it cannot be mistaken for a measured one.",
    cons: "Three tall panels: the third machine is below the fold on a laptop. A fourth host makes the page long. Nothing relates a waiting grant to what is running elsewhere.",
    render: (ctx, id) => ({ "busy-desktop": () => desktopA(ctx, BUSY), "busy-phone": () => phoneA(ctx, BUSY), "quiet-desktop": () => desktopA(ctx, QUIET), "quiet-phone": () => phoneA(ctx, QUIET), "grant-desktop": () => desktopA(ctx, BUSY, { open: "G-4821" }), "grant-phone": () => phoneA(ctx, BUSY, { open: "G-4821" }) })[id](),
  },
  {
    id: "b", name: "B · One Capacity page", screens: [...SIX, "moved-desktop"],
    line: "Auto-Dispatch and the Work page become one page, Capacity. The model allowance and the machines' CPU are two halves at the top; one timeline shows what started when; the lists under it open a grant in place.",
    pros: "Answers \"can we afford to start more\" with both limits in view, and puts the board walk's starts on the same clock as the machines' load. It also removes a page instead of adding one.",
    cons: "The largest change: it rewrites a page people already use, and the timeline is the densest thing on any of the three. With work grants off it must collapse back to today's Auto-Dispatch.",
    render: (ctx, id) => ({ "busy-desktop": () => desktopB(ctx, BUSY), "busy-phone": () => phoneB(ctx, BUSY), "quiet-desktop": () => desktopB(ctx, QUIET), "quiet-phone": () => phoneB(ctx, QUIET), "grant-desktop": () => desktopB(ctx, BUSY, { open: "G-4825" }), "grant-phone": () => phoneB(ctx, BUSY, { open: "G-4825" }), "moved-desktop": () => movedB(ctx) })[id](),
  },
  {
    id: "c", name: "C · Schedule first", screens: SIX, open: "G-4812",
    line: "The page is a lane chart. Each machine is a lane as tall as its CPU budget, grants are blocks stacked by the CPUs they hold, the CPU line runs over them, and a now line splits the past from what comes next.",
    pros: "The only layout where you see how full a machine is by looking at it: blocks fill the lane, the CPU line above the budget is heavy work nobody asked for, and the queue sits at the right edge of the lane that is waiting.",
    cons: "It asks the most of the reader (blocks, a line, two scales). Lane height follows CPU count, so a small machine is a thin strip. The right-hand zone is an order, not a time, and must say so.",
    render: (ctx, id) => ({ "busy-desktop": () => desktopC(ctx, BUSY), "busy-phone": () => phoneC(ctx, BUSY), "quiet-desktop": () => desktopC(ctx, QUIET), "quiet-phone": () => phoneC(ctx, QUIET), "grant-desktop": () => desktopC(ctx, BUSY, { open: "G-4812" }), "grant-phone": () => phoneC(ctx, BUSY, { open: "G-4812" }) })[id](),
  },
];
export const css = [heroCss, baseCss, phoneCss, cssA, cssB, cssC, cssC2, cssC3, cssS, cssS2].join("\n");

// the Settings section is shared by all three concepts
export const SHARED = { id: "settings", name: "Settings · Work section (shared)", line: "The Work section of Settings: off, on with a backend per machine, and a machine that is Ready but whose containers are not limited until an administrator runs an optional step.", screens: ["off-desktop", "on-desktop", "setup-desktop"], render: (ctx, id) => settingsWork(ctx, id.split("-")[0]) };
