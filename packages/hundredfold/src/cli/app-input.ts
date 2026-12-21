/** A function's one input, from the command line (contract §3): `--title Rice --minutes 20`, or whole with `--json`. */

export type ParsedInput = { ok: true; input: unknown } | { ok: false; error: string };

// No leading zero, so `--id 007` stays the text it was.
const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

function valueOf(text: string): unknown {
  if (text === "true" || text === "false") return text === "true";
  if (!NUMBER.test(text)) return text;
  const number = Number(text);
  // A long id would lose digits as a number.
  return Number.isInteger(number) && !Number.isSafeInteger(number) ? text : number;
}

interface Flag {
  name: string;
  /** Null for a flag given without a value. */
  value: string | null;
}

function readFlags(args: string[]): Flag[] | string {
  const flags: Flag[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (!token.startsWith("--") || token.length === 2) return `unexpected argument "${token}": give input as --name value`;
    const equals = token.indexOf("=");
    const next = args[index + 1];
    if (equals !== -1) flags.push({ name: token.slice(2, equals), value: token.slice(equals + 1) });
    else if (next !== undefined && !next.startsWith("--")) flags.push({ name: token.slice(2), value: args[++index]! });
    else flags.push({ name: token.slice(2), value: null });
  }
  return flags;
}

function wholeInput(flags: Flag[]): ParsedInput {
  if (flags.length > 1) return { ok: false, error: "--json gives the whole input: use it alone" };
  try {
    return { ok: true, input: JSON.parse(flags[0]!.value ?? "") };
  } catch {
    return { ok: false, error: "--json needs a JSON value" };
  }
}

export function parseInput(args: string[]): ParsedInput {
  const flags = readFlags(args);
  if (typeof flags === "string") return { ok: false, error: flags };
  if (flags.some((flag) => flag.name === "json")) return wholeInput(flags);
  const repeated = flags.find((flag, index) => flags.findIndex((other) => other.name === flag.name) !== index);
  if (repeated) return { ok: false, error: `--${repeated.name} is given twice; for a list use --json` };
  return { ok: true, input: Object.fromEntries(flags.map(({ name, value }) => [name, value === null ? true : valueOf(value)])) };
}
