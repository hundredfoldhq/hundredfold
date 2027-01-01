/** The class given to what the editor puts on the page that has no name of its own to be found by. */
export const FLOAT_CLASS = 'notes-editor-float'

/**
 * Every place the editor puts something that its own styles and variables must reach. A style the editor brings
 * matches only an element that is one of these or is inside one; this is the whole list, and the browser test fails
 * when the editor shows something anywhere else.
 *
 * The first is the editor's own element (`mount.ts`). The others are what the packages put elsewhere on the page.
 * They give no way to mark those without changing them, so they are named as the packages name them, all but the last.
 *
 * None may select by part of a `class` or `style` value. Chromium would then style everything under any element whose
 * value changes, the app's among them, on every change.
 */
export const EDITOR_ROOTS = [
  '.human-note',
  // Pop-ups, tooltips, submenus and the drop-downs of toolbars.
  '.blocksuite-portal',
  'affine-slash-menu',
  // The line that shows where a dragged block will land.
  'affine-drop-indicator',
  // What follows the pointer when blocks are dragged: from a page, and from a canvas.
  'editor-host',
  'edgeless-dnd-preview-element',
  // The card over a link to another document, which a stored note can hold.
  'reference-popup',
  // Menus on a touch screen.
  '[data-range-sync-exclude]',
  // The table's tip while rows or columns are dragged out. The class is ours.
  `.${FLOAT_CLASS}`,
] as const
