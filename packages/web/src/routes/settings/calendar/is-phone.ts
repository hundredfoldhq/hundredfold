import { tabLayoutMinWidth } from "@/lib/tab-layout-width"

/** Tailwind's md, where Settings' rows fold. The desktop app's md is lower (globals.css). */
const ROWS_FOLD_WIDTH = 768

/** Whether Settings is on a phone, at the width its rows fold at: what it opens is then a sheet. */
export const isPhone = (): boolean => window.matchMedia(`(max-width: ${Math.min(ROWS_FOLD_WIDTH, tabLayoutMinWidth()) - 1}px)`).matches
