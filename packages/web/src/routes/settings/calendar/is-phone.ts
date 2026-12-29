import { mdMinWidth } from "@/lib/tab-layout-width"

/** Whether Settings is on a phone, at the width its rows fold at (md): what it opens is then a sheet. */
export const isPhone = (): boolean => window.matchMedia(`(max-width: ${mdMinWidth() - 1}px)`).matches
