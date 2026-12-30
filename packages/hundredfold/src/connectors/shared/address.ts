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
