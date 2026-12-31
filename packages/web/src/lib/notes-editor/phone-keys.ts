/**
 * An Android keyboard sends no key to speak of with what it types: `keydown` says `Unidentified`, and only
 * `beforeinput` says it was a slash. The slash menu listens for the key alone, so it is told of one.
 */
export function tellOfSlash(host: HTMLElement): void {
  let unnamed = false
  host.addEventListener('keydown', (event) => (unnamed = event.key === 'Unidentified'), { capture: true })
  host.addEventListener(
    'beforeinput',
    (event) => {
      if (!unnamed || event.inputType !== 'insertText' || event.data !== '/') return
      // Ahead of the text, as a real key is: the menu waits for the slash to arrive.
      event.target?.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, composed: true }))
    },
    { capture: true },
  )
}
