/**
 * `alert`, `confirm` and `prompt` are the platform's own dialogs, and on a phone they say nothing of who asks. Each is
 * made to name the app before any of its code runs, so that one cannot pass for the installed app asking for a sign-in.
 */
const DIALOGS = ['alert', 'confirm', 'prompt'] as const

export function nameDialogs(target: Window, appName: string): void {
  // The app chose its name: on one line and short, it cannot push the rest out of sight.
  const heading = `The custom app \u201c${appName.replace(/\s+/g, ' ').trim().slice(0, 40)}\u201d says:`
  for (const name of DIALOGS) {
    const plain = target[name] as (message?: string, value?: string) => unknown
    if (typeof plain !== 'function') continue
    // Bound now, and called directly: anything looked up as a dialog is raised (`call`, an array's iterator) can be the
    // app's own by then, and would be handed the plain one.
    const own = plain.bind(target)
    const named = (message?: unknown, value?: unknown) => {
      const text = `${heading}\n\n${message === undefined ? '' : String(message)}`
      return value === undefined ? own(text) : own(text, String(value))
    }
    // An engine may keep the function on the window or on its prototype: neither is left with the plain one.
    for (let holder: object | null = target; holder; holder = Object.getPrototypeOf(holder) as object | null) {
      if (holder === target || Object.hasOwn(holder, name)) Object.defineProperty(holder, name, { value: named, writable: false, configurable: false })
    }
  }
}
