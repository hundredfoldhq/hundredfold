export interface LeadingAddress {
  /** The name written after the `@`. */
  name: string;
  /** How much of the text the address takes up, the separator after it included. */
  length: number;
}

/** The `@<name>` a message starts with. A name further in is not an address. */
export function leadingAddress(text: string | undefined): LeadingAddress | undefined {
  const match = /^\s*@([^\s,:;]+)[,:;]?\s*/.exec(text ?? "");
  const name = match?.[1]!.replace(/[.!?]+$/, "");
  return match && name ? { name, length: match[0].length } : undefined;
}

/** Whether a connector's settings let a message name the employee it is for. One bound to an employee never does. */
export function addressesEmployees(settings: { addressEmployees?: unknown; employee?: unknown }): boolean {
  return settings.addressEmployees === true && !settings.employee;
}

/** The key of an employee's own session for a chat, apart from the chat's own and from every other employee's. */
export function addressedSessionKey(chatKey: string, employee: string): string {
  return `${chatKey}:@${employee}`;
}

/** A display name as the line that heads an employee's answer: free text, or a number in an employee file, kept to one short line. */
export function labelLine(name: string | number): string {
  return [...String(name).replace(/[\s\p{Cc}]+/gu, " ").trim()].slice(0, 64).join("");
}
