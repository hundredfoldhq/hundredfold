import fs from "node:fs/promises";
import path from "node:path";
import { initDb } from "../shared/db.js";
import { APP_TABLES } from "./migrate.js";

/** Delete what an app has stored (research R12): its rows in every app table and its data folder. Not its own folder,
 *  and not its settings. */
export async function deleteAppData(id: string, dataRoot: string): Promise<void> {
  const db = initDb();
  db.transaction(() => {
    for (const table of APP_TABLES) db.prepare(`DELETE FROM ${table} WHERE app_id = ?`).run(id);
  })();
  await fs.rm(path.join(dataRoot, id), { recursive: true, force: true });
}
