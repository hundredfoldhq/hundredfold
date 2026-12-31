/**
 * The notes editor under `pnpm dev`. The dev server otherwise bundles dependencies ahead with a tool that runs neither
 * of the two steps the editor's sources need, so its packages are left to the plugins of `notesEditorSources`. What
 * they import that is written for Node's `require` still has to be bundled ahead, and is only found by being named, by
 * the way that leads to it.
 */
import fs from 'node:fs'
import path from 'node:path'

interface Manifest {
  type?: string
  main?: string
  module?: string
  exports?: unknown
  dependencies?: Record<string, string>
}

interface Found {
  name: string
  dir: string
  /** `a > b > c`, as the dev server takes the name of a package it cannot see from the app. */
  way: string
}

const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Manifest
const ours = (name: string) => name.startsWith('@blocksuite/')

/** Where Node would find `name` from the package in `dir`. */
function find(dir: string, name: string): string | undefined {
  for (let at = fs.realpathSync(dir); at !== path.dirname(at); at = path.dirname(at)) {
    const found = path.join(at, 'node_modules', name)
    if (fs.existsSync(path.join(found, 'package.json'))) return found
  }
}

const forRequire = (pkg: Manifest) => pkg.type !== 'module' && !pkg.module && !JSON.stringify(pkg.exports ?? {}).includes('"import"')

/** One that is only types, or only data, has nothing to bundle, and naming it stops the server or draws a warning. */
const runs = (dir: string, pkg: Manifest) => (pkg.main ? !pkg.main.endsWith('.json') : !!pkg.exports || fs.existsSync(path.join(dir, 'index.js')))

// A test runner that one of the editor's packages lists as a dependency. Nothing of the editor imports it.
const TOOLING = new Set(['vitest'])

function dependencies({ dir, way }: Found): Found[] {
  return Object.keys(read(dir).dependencies ?? {}).flatMap((name) => {
    const found = name.startsWith('@types/') || TOOLING.has(name) ? undefined : find(dir, name)
    return found ? [{ name, dir: found, way: `${way} > ${name}` }] : []
  })
}

/** `root` is the web package's own directory. */
export function notesEditorDevDeps(root: string): { exclude: string[]; include: string[] } {
  // Through the editor's packages, and on through what they import that the dev server can serve as it stands: what
  // any of those imports in turn is found no other way.
  const queue: Found[] = Object.keys(read(root).dependencies ?? {})
    .filter(ours)
    .map((name) => ({ name, dir: find(root, name)!, way: name }))
  const seen = new Set<string>()
  const editor = new Set<string>()
  const include = new Map<string, string>()
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (seen.has(at.dir)) continue
    seen.add(at.dir)
    if (ours(at.name)) editor.add(at.name)
    for (const next of dependencies(at)) {
      const pkg = read(next.dir)
      if (ours(next.name) || !forRequire(pkg)) queue.push(next)
      else if (!include.has(next.name) && runs(next.dir, pkg)) include.set(next.name, next.way)
    }
  }
  return { exclude: [...editor], include: [...include.values()] }
}
