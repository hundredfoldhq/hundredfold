#!/usr/bin/env node
/**
 * `tsc --noEmit`, less the errors inside the notes editor's own files.
 *
 * `@blocksuite/*` is published as TypeScript source, not as declarations, so importing it makes tsc check it
 * too, under this package's settings and DOM types, and `skipLibCheck` covers only `.d.ts` files. Those errors
 * are not ours to fix. Everything reported anywhere else still fails, including a misuse of the editor's types
 * in our code.
 */
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const manifest = require.resolve("typescript/package.json")
const tsc = path.join(path.dirname(manifest), require(manifest).bin.tsc)

/** A diagnostic starts at the margin; the lines that explain it are indented under it. */
export function ownDiagnostics(output) {
  const blocks = []
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    if (/^\s/.test(line) && blocks.length > 0) blocks[blocks.length - 1] += `\n${line}`
    else blocks.push(line)
  }
  return blocks.filter((block) => !/^[^\n(]*node_modules[\\/]@blocksuite[\\/]/.test(block))
}

/** Exit 1 and 2 are "there are diagnostics". A tsc that was killed, or failed without naming any, proved nothing. */
export function provedNothing(status, output) {
  if (status === 0) return false
  return !((status === 1 || status === 2) && output.includes("error TS"))
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
  const run = spawnSync(process.execPath, [tsc, "--noEmit", "--pretty", "false"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  })
  const output = [run.stdout, run.stderr].join("")
  const own = ownDiagnostics(output)
  if (own.length > 0) console.error(own.join("\n"))
  const broken = provedNothing(run.status, output)
  if (broken) console.error(`tsc exited with ${run.status ?? run.signal}\n${run.error?.message ?? output.slice(-2000)}`)
  process.exitCode = own.length > 0 || broken ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
