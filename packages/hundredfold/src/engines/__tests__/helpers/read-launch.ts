/**
 * A remote launch command with the word the login shell hands on read back to the line it holds, so a test can look for
 * the launch's own words in it. Any other command is returned as it is. The inverse of `shqAnyShell`, in which every
 * quote and backslash of the line sits in a double-quoted run.
 */
export function readLaunch(command: string): string {
  const match = /^([\s\S]*?)exec (?:'[^']*' --norc -p|sh) -c '([\s\S]*)'$/.exec(command);
  if (!match) return command;
  return match[1]! + match[2]!.replace(/'"([\\']+)"'/g, (_, run: string) => run.replace(/\\\\/g, "\\"));
}
