/**
 * Every place the editor puts something that its own styles must reach. A style the editor brings matches only an
 * element that is one of these or is inside one; this is the whole list, and the browser test fails when an element
 * is added to the page outside it.
 *
 * `.human-note` is the editor's own element (`mount.ts`). The rest are what the packages put elsewhere on the page,
 * named as they name them, since they give no way to mark them.
 */
export const EDITOR_ROOTS = ['.human-note'] as const
