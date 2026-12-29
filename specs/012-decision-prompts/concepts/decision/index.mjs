// Three variants of the decision card. Each renders the same nine screens; only the card's option area differs.
import { css as heroCss } from "./hero-css.mjs";
import { css as dpCss } from "./css.mjs";
import { screensFor, SCREEN_IDS } from "./screens.mjs";

export const VARIANTS = [
  {
    id: "a-rows",
    name: "A · Stacked rows",
    line: "Each option is a full-width row with its detail under the label; the recommended row carries a Recommended chip.",
    pros: "Reads like a menu, so long labels and details are never truncated; the same markup works at 448px, 900px and on the phone, where the rows are already 64px tall.",
    cons: "The tallest of the three (about 330px open on desktop); a Needs you list with several decisions gets long.",
  },
  {
    id: "b-buttons",
    name: "B · Button row",
    line: "One button per option in a row, detail as a caption under each; the recommended one is the primary button.",
    pros: "The recommended answer is visually obvious and options read as actions. Medium height.",
    cons: "Needs short labels: at 448px each button is about 130px wide and an 80-character label wraps to five lines. It stacks to one column on the phone, where it matches A.",
  },
  {
    id: "c-compact",
    name: "C · Compact, expands",
    line: "Collapsed it shows the recommended answer with Choose recommended and All options; expanded it lists every option in tight rows.",
    pros: "Shortest card, best for Needs you with many items and for long comment threads; one click for the usual case.",
    cons: "Two clicks for anything but the recommended answer, and one click on Choose recommended is easy to hit by accident. When collapsed the other options are not visible, which FR-016 wants on the phone, so phone chat shows it expanded.",
  },
];

export function buildVariant(v) {
  return { meta: { id: v.id, name: v.name }, css: [heroCss, dpCss].join("\n"), screens: screensFor(v.id.slice(0, 1).toUpperCase()) };
}
export { SCREEN_IDS };
