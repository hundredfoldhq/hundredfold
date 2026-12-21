import path from "node:path";
import { APP_DATA_DIR, APPS_DIR } from "../shared/paths.js";

export { APPS_DIR, APP_DATA_DIR };

/** An app's folder. The id is checked against `APP_ID_PATTERN` by every caller that takes one from a request, so it
 *  can never carry a separator. */
export function appDir(id: string): string {
  return path.join(APPS_DIR, id);
}

/** Where an app may write files. Outside `apps/`, which the gateway watches: a write there must not rebuild the app. */
export function appDataDir(id: string): string {
  return path.join(APP_DATA_DIR, id);
}
