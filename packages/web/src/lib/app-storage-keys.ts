/**
 * Where the dashboard keeps what each custom app stored from its frame (apps/frame/app-storage.ts). An app id holds no `@`,
 * so the rest of the name is the gateway's id whatever is in it.
 */
export const APP_STORAGE_PREFIX = "hundredfold.app-storage:"

export function appStorageKey(appId: string, gatewayId: string): string {
  return `${APP_STORAGE_PREFIX}${appId}@${gatewayId}`
}

export function isAppStorageOf(key: string, gatewayId: string): boolean {
  return key.startsWith(APP_STORAGE_PREFIX) && key.slice(key.indexOf("@") + 1) === gatewayId
}
