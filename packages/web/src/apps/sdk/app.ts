/**
 * `@hundredfold/app`: the one module an app's page imports.
 *
 * The UI primitives and the host verbs are the plugin SDK's (`./index`), carried over as FR-025 asks. This adds what an
 * app has and a plugin did not: `shared` and `useShared`, `internal`, `AppLink`, `openTab` and `useAppPath`. Those that
 * need to know which app is asking (`shared`, `openTab`) are made per app by `appSdkFor`, which the loader puts behind
 * each app's own specifier shim; the ones exported here for any other importer say so rather than guess.
 *
 * The types an app is checked against are the hand-written `app-sdk/index.d.ts` in the gateway package; a test holds
 * every value it declares to an export here.
 */
import { createShared, useShared } from './shared'
import { createPageApi, useAppPath } from './page'

export * from './index'
export { useShared, useAppPath }

/** Marks a server function that only the gateway's own code calls. In the page build such a member is removed. */
export function internal<F extends (...args: never[]) => unknown>(fn: F): F {
  return fn
}

function unbound(name: string): never {
  throw new Error(`${name} is only available to an app's own code: import it from @hundredfold/app inside an app`)
}

/** Declares shared data. Each app gets its own, keyed by its id; this copy is for code outside any app. */
export const shared: ReturnType<typeof createShared> = {
  value: () => unbound('shared.value'),
  list: () => unbound('shared.list'),
  map: () => unbound('shared.map'),
}

export const AppLink: ReturnType<typeof createPageApi>['AppLink'] = createPageApi('').AppLink

export function openTab(): never {
  return unbound('openTab')
}

/** The module namespace an app's own import gets: this one, with the names that depend on the app bound to it. */
export function appSdkFor(appId: string, base: Record<string, unknown>): Record<string, unknown> {
  const page = createPageApi(appId)
  return { ...base, shared: createShared(appId), AppLink: page.AppLink, openTab: page.openTab }
}
