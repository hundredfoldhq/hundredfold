import base from "../calendar-kit/style.mjs";
import { screensFor, SCREEN_LABELS, SIZES } from "../calendar-kit/screens.mjs";

// Boards: colour says whose work it is, and the fill says what kind of thing it is. Equal days on plain white.
const css = String.raw`
.pane__b{--open:350px;--slot:498px;--date-x:290px;--block:206px}
.ev--work{background:var(--b);color:#fff}
.ev--work.is-done{background:color-mix(in oklab,var(--b) 13%,var(--surface));color:color-mix(in oklab,var(--b) 62%,var(--ink))}.ev--work.is-done .ev__t{font-weight:500}
.ev--event,.ev--fixed{background:var(--surface);box-shadow:inset 0 0 0 1.5px color-mix(in oklab,var(--foreground) 34%,var(--surface))}.ev--event .ev__meta,.ev--fixed .ev__meta{color:var(--ink2)}
.ev--event.is-past{box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 16%,var(--surface));color:var(--ink2)}
.ev--off{background:color-mix(in oklab,var(--foreground) 7%,var(--surface));color:var(--ink2)}.ev--off .ev__t{font-weight:500}
.ev--preview,.any{color:color-mix(in oklab,var(--b) 62%,var(--ink))}.any{border-color:color-mix(in oklab,var(--b) 70%,var(--surface))}.any.is-real{border:0;background:var(--b);color:#fff;font-weight:500}
/* personal work has a folded corner, so it is told from shared work without seeing colour; its dot is square */
:is(.ev,.ml,.any,.sw).b-personal{position:relative;border-top-right-radius:0}.ev.b-personal{position:absolute}:is(.ev,.ml,.any,.sw).b-personal::before{content:"";position:absolute;top:0;right:0;width:var(--fold);height:var(--fold);--fold:10px;background:linear-gradient(to bottom left,var(--surface) 50%,color-mix(in oklab,var(--b) 45%,white) 50%)}:is(.ml,.any).b-personal::before{--fold:8px}.sw.b-personal::before{--fold:7px}:is(.ev--preview,.any:not(.is-real)).b-personal::before{top:-1px;right:-1px}
.dot.b-personal{border-radius:1.5px}.ev--preview{background:var(--surface);border:1px dashed color-mix(in oklab,var(--b) 70%,var(--surface))}.ev--preview .ev__t{font-weight:500}
.hd.is-today .hd__wd{color:var(--ink);font-weight:600}.hd.is-today .hd__n{background:var(--ink);color:var(--background);border-radius:8px;padding:0 7px}
.ml--work{background:var(--b);color:#fff;font-weight:500}.ml--work.is-done{background:color-mix(in oklab,var(--b) 13%,var(--surface));color:color-mix(in oklab,var(--b) 62%,var(--ink))}.ml--event,.ml--fixed{box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--foreground) 30%,var(--surface))}
.mc.is-off{background:color-mix(in oklab,var(--foreground) 2.5%,transparent)}
.dot.is-ev{background:none;box-shadow:inset 0 0 0 1.5px var(--ink2)}
.plan .is-now{background:var(--b);color:#fff}.plan li button:not(.is-now,.is-done){background:color-mix(in oklab,var(--b) 13%,var(--surface));color:color-mix(in oklab,var(--b) 62%,var(--ink))}
`;
export default {
  meta: {
    id: "calendar-boards", name: "Calendar · Boards", tagline: "Colour says which board the work is from. The fill says what kind of thing it is.",
    rationale: "Seven equal days on plain white, with the grid running to the edges of the pane. Work is solid in its board's colour, personal work has a folded corner as well, meetings are outlined, blocked time is hatched, and a repeat that is not a Todo yet is dashed, so a week reads from across the room and personal work is told from shared work without a label.",
    tradeoffs: { accessibility: "White on every board colour clears 4.5:1 in both themes. Kind is told by fill and outline as well as colour, and a deadline that will be missed says so in words.", density: "Seven to fourteen equal days, as many as fit at 132px.", implementation: "Needs a colour for each board, which the product does not store today. Otherwise it restyles what is there." },
    nav: "One toolbar row: title, dates, scheduler status, lists, view, Add.", type: "Inter. Titles on the grid are 12.5px semibold, times 11px, and nothing is smaller.", shape: "6px blocks with no border; 16px popovers.", density: "high",
    palette: { light: ["#ffffff", "#24319b", "#037a69", "#800b66", "#8949d0"], dark: ["#18181b", "#2f41ab", "#037a69", "#82126c", "#8c4cd3"] },
    stylesheets: ["../vendor/heroui.min.css"], screenLabels: SCREEN_LABELS, sizes: SIZES,
  },
  css: base + css,
  screens: screensFor({ id: "boards", daylight: false, todayFr: 1, nowCard: false }),
};
