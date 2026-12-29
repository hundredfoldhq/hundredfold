/**
 * Secrets known by their value, taken out of whatever the gateway writes down. A webhook's secret is part of its
 * address, and a caller may well send the address back in a body, so no rule about shapes would catch it.
 */

const values = new Set<string>();

/** Short strings are left alone: replacing one everywhere would mangle unrelated text. */
export function hideSecretValue(value: string): void {
  if (value.length >= 16) values.add(value);
}

export function scrubSecretValues(text: string): string {
  let out = text;
  for (const value of values) if (out.includes(value)) out = out.replaceAll(value, "***");
  return out;
}
