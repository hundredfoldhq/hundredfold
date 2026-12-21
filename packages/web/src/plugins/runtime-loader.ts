/**
 * The no-build ESM door (`.plans/plugins.md` §4). One `client.js` takes this
 * pipeline:
 *
 *   source -> reject unsupported bare specifiers -> rewrite the mapped ones to
 *   live shim blobs -> blob `import()` -> validate the default export ->
 *   `register(ctx)`
 *
 * Registration is unconditional: the gateway only serves the client half of a
 * plugin the operator enabled in `config.yaml`, so being handed a source here
 * IS the decision. The dashboard keeps no enablement state of its own.
 *
 * Loading an id that is already live disposes the previous incarnation first,
 * so a saved edit is a clean reload rather than a second registration beside
 * the first.
 *
 * SECURITY, and §9 is blunt about it: this is error isolation, not a capability
 * boundary. A loaded plugin is evaluated as ESM in the dashboard's own realm
 * with the app's full authority. It cannot crash the app; it can do anything the
 * app can. That is acceptable for a local directory the operator controls, and
 * it is exactly why a remote source may not reuse this pipeline as it stands.
 */
import { installPluginSdk, sdkImportMap } from './sdk/runtime'
import { importSpecifierRe, rewriteSpecifiers, unsupportedImports } from '@/apps/loader'
import { createPluginContext, type HundredfoldPlugin } from './plugin-context'

// The import rewrite moved to apps/loader.ts, which apps use too; the exports here stay for what imports them.
export { importSpecifierRe }

/** Every failure this loader raises, named so a caller can tell a rejected
 *  plugin from a bug in the loader itself. */
export class PluginLoadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginLoadError'
  }
}

/** Live plugins: id -> the disposers of its current incarnation. */
const loaded = new Map<string, (() => void)[]>()

/** Evaluate the rewritten source as a module. The URL is revoked either way —
 *  an import that threw has still consumed it. */
async function evaluate(source: string): Promise<unknown> {
  const url = URL.createObjectURL(
    new Blob([rewriteSpecifiers(source, sdkImportMap())], { type: 'text/javascript' }),
  )

  try {
    return await import(/* @vite-ignore */ url)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The default export, checked field by field. Everything downstream treats the
 *  result as a plugin, so this is the only place its shape is in doubt. */
function validate(module: unknown, origin: string): HundredfoldPlugin {
  const reject = (problem: string) => new PluginLoadError(`${origin}: ${problem}`)
  const exported: unknown = (module as { default?: unknown }).default

  if (typeof exported !== 'object' || exported === null) {
    throw reject('client.js must default-export a plugin object { id, name?, register(ctx) }')
  }

  const { id, name, register } = exported as Record<string, unknown>
  if (typeof id !== 'string' || id === '') throw reject('a plugin needs a non-empty string id')
  if (typeof register !== 'function') {
    throw reject(`register must be a function, not ${typeof register}`)
  }
  if (name !== undefined && typeof name !== 'string') {
    throw reject(`name must be a string when present, not ${typeof name}`)
  }

  // The three checks above are what make this cast true; `register` needs it
  // because `typeof x === 'function'` narrows to `Function`, which is not callable
  // with the context type.
  return { id, name, register: register as HundredfoldPlugin['register'] }
}

/** Register the plugin, disposing whatever it is replacing. */
function activate(plugin: HundredfoldPlugin): void {
  // A reload disposes the previous incarnation before the new one registers.
  // Registering first would leave the old disposers holding entries that the
  // new registration has already replaced.
  unloadRuntimePlugin(plugin.id)
  const disposers: (() => void)[] = []
  loaded.set(plugin.id, disposers)

  try {
    plugin.register(createPluginContext(plugin.id, (dispose) => disposers.push(dispose)))
  } catch (error) {
    // Whatever it managed to register before it threw is already tracked above,
    // so the half-built incarnation still comes down on the next unload.
    console.error(`[plugins] ${plugin.id} threw while registering`, error)
  }
}

/** Dispose one plugin's current incarnation. */
export function unloadRuntimePlugin(id: string): void {
  for (const dispose of loaded.get(id) ?? []) {
    try {
      dispose()
    } catch (error) {
      // One cleanup throwing must not strand the rest of the same plugin's
      // disposers, or a reload leaves half the previous incarnation live.
      console.error(`[plugins] ${id} threw while disposing`, error)
    }
  }
  loaded.delete(id)
}

/**
 * Evaluate and register one plugin. Returns the id it loaded under — which is
 * the plugin's own, not necessarily `origin` — or null if it was rejected.
 *
 * `origin` is the directory the source came from. It names the failure, so a
 * plugin too broken to have an id is still something a reader can place.
 */
export async function loadRuntimePlugin(source: string, origin: string): Promise<string | null> {
  try {
    // Inside the try because it now fetches the SDK barrel's chunk: a deploy
    // that superseded it should be reported against this plugin, not surface as
    // an unhandled rejection in the reconcile pass above.
    await installPluginSdk()

    const unsupported = unsupportedImports(source, sdkImportMap())
    if (unsupported.length > 0) {
      throw new PluginLoadError(
        `${origin} imports ${unsupported.join(', ')}, which this loader cannot resolve. ` +
          `A plugin may import only ${Object.keys(sdkImportMap()).join(', ')}.`,
      )
    }

    const plugin = validate(await evaluate(source), origin)
    activate(plugin)
    return plugin.id
  } catch (error) {
    console.error(`[plugins] ${origin} failed to load`, error)
    return null
  }
}
