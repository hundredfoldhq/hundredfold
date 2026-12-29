/**
 * The words the `hundredfold app` grammar reads where an app's own names go (contract §8). Either is a load error: an
 * app or a function called by one of them could never be reached from the command line.
 */

/** Read before an app id: `hundredfold app list`, `app check`, `app enable`. */
export const RESERVED_APP_IDS: ReadonlySet<string> = new Set(["list", "check", "enable", "disable", "help"]);

/** Read after an app id: `hundredfold app <id> help`, `<id> state`, `<id> purge`. */
export const RESERVED_FUNCTION_NAMES: ReadonlySet<string> = new Set(["help", "state", "timers", "webhooks", "purge"]);
