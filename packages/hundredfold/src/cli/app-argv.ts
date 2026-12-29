/** Options of the program itself that take a value, so the word after one is not the command. */
const VALUED = new Set(["-i", "--instance"]);

/**
 * `hundredfold app ...` takes everything after `app` as it is written: a function's `--flags` are the app's, not the
 * program's. A `--` after the command word says that to the parser.
 */
export function appArgv(argv: string[]): string[] {
  for (let index = 2; index < argv.length; index++) {
    const token = argv[index]!;
    if (VALUED.has(token)) index++;
    else if (!token.startsWith("-")) return token === "app" ? [...argv.slice(0, index + 1), "--", ...argv.slice(index + 1)] : argv;
  }
  return argv;
}
