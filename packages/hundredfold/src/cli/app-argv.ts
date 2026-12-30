/** Options of the program itself that take a value, so the word after one is not the command. */
const VALUED = new Set(["-i", "--instance"]);

/** Where the command word is, past the program's own options; -1 when there is none. */
export function commandIndex(argv: readonly string[]): number {
  for (let index = 2; index < argv.length; index++) {
    if (VALUED.has(argv[index]!)) index++;
    else if (!argv[index]!.startsWith("-")) return index;
  }
  return -1;
}

/**
 * `hundredfold app ...` takes everything after `app` as it is written: a function's `--flags` are the app's, not the
 * program's. A `--` after the command word says that to the parser.
 */
export function appArgv(argv: string[]): string[] {
  const index = commandIndex(argv);
  return argv[index] === "app" ? [...argv.slice(0, index + 1), "--", ...argv.slice(index + 1)] : argv;
}
