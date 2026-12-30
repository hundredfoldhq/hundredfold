// One `grant` command of the built package against a state folder and unit names of a test's own:
//   node grant-harness.mjs '<host overrides as JSON>' run '<flags as JSON>' word ... | list | cancel <id> | check | sync
import { fileURLToPath } from "node:url";

const dist = (name) => new URL(`../../../dist/src/work-grants/${name}.js`, import.meta.url);
const [hostJson, command, ...rest] = process.argv.slice(2);
const cli = await import(dist("cli"));
const { grantHost } = await import(dist("host"));
const host = grantHost(JSON.parse(hostJson));

const commands = {
  run: () => cli.run(rest.slice(1), JSON.parse(rest[0]), host),
  list: () => cli.list({ json: true }, host),
  cancel: () => cli.cancel(rest[0], host),
  check: () => cli.check({ json: true }, host),
  sync: () => cli.sync(host),
};
process.exitCode = await commands[command]();
export const harness = fileURLToPath(import.meta.url);
