/**
 * The SDK's own error types, in a module of their own so the host and the
 * permission gate can both raise them without importing each other. `host.ts`
 * re-exports `AppSdkError`, which is the name an app author knows.
 */

/** Every failure the SDK raises, named so an app author can tell an SDK
 *  problem from one of their own. */
export class AppSdkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AppSdkError'
  }
}
