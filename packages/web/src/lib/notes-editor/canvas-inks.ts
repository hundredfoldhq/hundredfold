/**
 * The few colours a new shape, arrow or stroke may have, on the light ground and on the dark: ours rather than the
 * editor's, whose pale ones are lost on white. Each is at least 3:1 against its ground. Both are written into the note,
 * so it reads the same to everybody. Kept apart from the editor, for the screen's bar to show them.
 */
export const CANVAS_INKS = {
  grey: { light: '#6b6b70', dark: '#9a9aa0' },
  blue: { light: '#1f6fcc', dark: '#4a9bf0' },
  green: { light: '#00801a', dark: '#1fb536' },
  yellow: { light: '#9a6700', dark: '#d89a1c' },
  red: { light: '#cc2b20', dark: '#ff6259' },
}

export type CanvasColour = keyof typeof CANVAS_INKS
