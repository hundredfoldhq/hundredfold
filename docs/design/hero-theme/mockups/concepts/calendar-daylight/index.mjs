import base from "../calendar-kit/style.mjs";
import { screensFor, SCREEN_LABELS, SIZES } from "../calendar-kit/screens.mjs";

// Daylight: the ground is the hour. Today is twice as wide, and the only saturated thing on it is what you are doing now.
const css = String.raw`
.pane__b{--open:445px;--slot:572px;--date-x:16px;--block:316px}
[data-theme=light]{--night:oklch(89.5% .042 256);--dusk:oklch(95% .022 250);--noon:var(--surface);--meet:oklch(33% .045 260)}
[data-theme=dark]{--night:oklch(13% .035 262);--dusk:oklch(19% .03 260);--noon:oklch(25.5% .014 262);--meet:oklch(43% .055 260)}
.cal--sky .hours{background-image:repeating-linear-gradient(to bottom,var(--rule) 0 1px,transparent 1px var(--pph)),linear-gradient(to bottom,var(--night) 0 18%,var(--dusk) 29%,var(--noon) 37.5% 73%,var(--dusk) 80%,var(--night) 90%);background-position:var(--gut) 0,0 0}
.col.is-closed{background:color-mix(in oklab,var(--night) 38%,transparent)}
.ev--work{background:var(--overlay);color:var(--ink);box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 16%,var(--overlay)),0 1px 2px color-mix(in oklab,var(--eclipse) 10%,transparent)}.ev--work .ev__meta{color:var(--ink2)}
.ev--work.is-done{background:color-mix(in oklab,var(--overlay) 55%,var(--noon));color:var(--ink2);box-shadow:inset 0 0 0 1px var(--rule)}.ev--work.is-done .ev__t{font-weight:400;text-decoration:line-through}
.ev--work.is-now{background:var(--accent);color:var(--accent-foreground);box-shadow:none}.ev--work.is-now .ev__meta{color:inherit}
.ev--event,.ev--fixed{background:var(--meet);color:#fff}.ev--event.is-past{background:color-mix(in oklab,var(--night) 60%,var(--noon));color:var(--ink2)}
.ev--off{background:color-mix(in oklab,var(--night) 48%,var(--noon));color:var(--ink2)}.ev--off .ev__t{font-weight:500}
.ev--preview{background:none;border:1px dashed color-mix(in oklab,var(--foreground) 38%,transparent);color:var(--ink2)}.ev--preview .ev__t{font-weight:500}
.col.is-today .ev:not(.is-short){padding:7px 11px;font-size:14px;line-height:18px}.col.is-today .ev:not(.is-short) .ev__meta{font-size:12px}
.hd.is-today{align-items:center}.hd{padding-block:2px 4px}.hd.is-today .hd__wd{font-size:22px;line-height:26px;font-weight:600;color:var(--ink);letter-spacing:-.015em}.hd.is-today .hd__n{display:none}
.ml{padding:0 4px}.ml--work{font-weight:500}.ml i{color:var(--ink2)}.ml--event span,.ml--fixed span{color:var(--ink2)}.ml.is-done span{text-decoration:line-through;color:var(--ink2)}
.ml__day{position:relative;display:block;height:6px;margin:0 4px 4px;border-radius:3px;background:var(--night);overflow:hidden;flex:none}.ml__day i{position:absolute;top:0;bottom:0;background:color-mix(in oklab,var(--foreground) 45%,transparent);border-right:1px solid var(--surface)}.ml__day i.is-work{background:var(--accent)}
.mc.is-off,.mc:nth-child(7n),.mc:nth-child(7n-1){background:color-mix(in oklab,var(--night) 30%,var(--surface))}
.dot{background:var(--ink2)}.dot.is-ev{background:none;box-shadow:inset 0 0 0 1.5px var(--ink2)}.pm__g .is-picked .dot:not(.is-ev){background:currentColor}
.any.is-real{border:0;background:var(--overlay);color:var(--ink);font-weight:500;box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 16%,var(--overlay))}
.plan .is-now{background:var(--accent);color:var(--accent-foreground)}.plan li button:not(.is-now,.is-done){box-shadow:inset 0 0 0 1px var(--rule2)}
`;
export default {
  meta: {
    id: "calendar-daylight", name: "Calendar · Daylight", tagline: "The ground is the hour. Today is wide, and the one bright thing is what you are doing now.",
    rationale: "The day runs from night through noon to night behind the blocks, so all 24 hours are there without a label saying which are yours. The week starts today, so today is drawn twice as wide with room for whole titles. Work is a plain card, meetings are dark, and only the block you are in is in the accent.",
    tradeoffs: { accessibility: "Only hour labels and upcoming repeats sit on the changing ground, and both clear 4.5:1 on its darkest step, measured from the pixels.", density: "Today at twice the width costs one day of seven at the same pane width.", implementation: "Two new ground tokens a theme and a grid whose first column is wider. No stored data is needed." },
    nav: "One toolbar row: title, dates, scheduler status, lists, view, Add.", type: "Inter. Titles on the grid are 12.5px semibold, times 11px, and nothing is smaller.", shape: "6px cards; 16px popovers.", density: "medium",
    palette: { light: ["#ffffff", "#cdd8f3", "#f2e4f3", "#2c3550", "#006edf"], dark: ["#1f2127", "#050a1c", "#1a1020", "#bfc9dd", "#2a8cff"] },
    stylesheets: ["../vendor/heroui.min.css"], screenLabels: SCREEN_LABELS, sizes: SIZES,
  },
  css: base + css,
  screens: screensFor({ id: "daylight", daylight: true, todayFr: 2, nowCard: true }),
};
