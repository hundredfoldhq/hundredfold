/** What is the browser's own, taken before any app code runs, whatever that makes of it later. */

/** Reads a property as the browser has it. */
export function reader<Of extends object, Name extends keyof Of>(of: { prototype: Of }, name: Name): (from: Of) => Of[Name] {
  const { get } = Object.getOwnPropertyDescriptor(of.prototype, name)!
  return Function.prototype.call.bind(get!) as (from: Of) => Of[Name]
}

/** Calls a method as the browser has it. */
export const method = <Of>(of: (this: Of) => void): ((on: Of) => void) => Function.prototype.call.bind(of) as (on: Of) => void
