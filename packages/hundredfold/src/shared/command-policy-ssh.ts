/**
 * What an `ssh` command line does on the host it is typed on. Its script runs on
 * the target, but its options may name files here (`-E`, `-F`, `-i`) or programs
 * to run here (`ProxyCommand`).
 */
import { unquote } from "../work-grants/grant-line.js";

/** `ssh` options that take a value, in the same word or the next. */
const TAKES_VALUE = new Set("bceilmopBDEFIJLOPQRSWw");
/** `-o` keys whose value `ssh` hands to a shell on this host. */
const RUNS_HERE = new Set(["proxycommand", "localcommand", "knownhostscommand"]);
/** `-o <key>=<value>`, or with a space between, as in its config file. */
const CONFIG_LINE = /^\s*(\w+)(?:\s*=\s*|\s+)([\s\S]*)$/;
/** Quoted or escaped text: the shell expands nothing in it to more or fewer words. */
const QUOTED = /'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?/g;

export interface SshLocalPart {
  /** Option values, any of which may be a file `ssh` opens here. */
  files: string[];
  /** Command lines `ssh` runs here. */
  scripts: string[];
  /** Whether a brace group among the options leaves unsaid what they are. */
  unsure: boolean;
}

function addOption(part: SshLocalPart, letter: string, value: string): void {
  const [, key, setting] = (letter === "o" && CONFIG_LINE.exec(value)) || [];
  if (key === undefined) part.files.push(value);
  else if (RUNS_HERE.has(key.toLowerCase())) part.scripts.push(setting!);
  else if (key.toLowerCase() !== "remotecommand") part.files.push(setting!);
}

/** Reads the options in `word` (`-vE file`) and says whether the value of the last one is the word after it, `next`. */
function readOptions(part: SshLocalPart, word: string, next: string | undefined): boolean {
  const at = [...word].findIndex((letter, n) => n > 0 && TAKES_VALUE.has(letter));
  if (at < 0) return false;
  const attached = word.slice(at + 1);
  addOption(part, word[at]!, attached || unquote(next ?? ""));
  return !attached;
}

/**
 * Reads `args` (the words after `ssh`, redirections removed) as OpenSSH does:
 * options stand before the host and after it, up to the first word of the remote
 * command. A bare word the shell may expand to nothing (`$x`, `zz*`) is not taken
 * for the host or for that first word, since `ssh` then reads on.
 */
export function sshLocalPart(args: readonly string[]): SshLocalPart {
  const part: SshLocalPart = { files: [], scripts: [], unsure: false };
  let named = 0;
  for (let i = 0; i < args.length && named < 2; i++) {
    const word = unquote(args[i]!);
    const bare = args[i]!.replace(QUOTED, "");
    const isOption = /^-./.test(word);
    if (bare.includes("{") && (isOption || bare.startsWith("{"))) return { ...part, unsure: true };
    if (isOption) i += readOptions(part, word, args[i + 1]) ? 1 : 0;
    else if (!/[$*?[]/.test(bare)) named++;
  }
  return part;
}
