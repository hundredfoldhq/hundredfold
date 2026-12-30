/** Stands in for text that sits loose on the canvas, outside a card, which is not one of the canvas's things. */

export class EdgelessTextBlockComponent {}

/** The tool the canvas's `t` key picks. `left-out.ts` registers a tool of this name that goes back to the pointer. */
export class TextTool {
  static toolName = 'text'
}

export const insertEdgelessTextCommand = () => {}
export const mountTextElementEditor = () => {}
