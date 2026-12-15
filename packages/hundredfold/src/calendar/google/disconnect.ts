import type { Database as DatabaseType } from "better-sqlite3";
import { deleteConnectionData, listConnectedOwners, readConnection } from "./connections.js";
import { GoogleError } from "./http.js";
import type { GoogleAuth } from "./oauth.js";
import { removeTokens } from "./token-files.js";

/**
 * Disconnecting (FR-065): optionally delete the dedicated calendar, and with it everything Hundredfold wrote, then
 * forget the account. Todos made from its events stay, with the time they had.
 */

export interface Disconnect {
  db: DatabaseType;
  home: string;
  auth: GoogleAuth;
  owner: string;
  deleteCalendar: boolean;
}

/** The grant is withdrawn too, unless another calendar here is connected to the same account and uses it. */
async function revoke(db: DatabaseType, auth: GoogleAuth, owner: string, account: string): Promise<void> {
  const shared = listConnectedOwners(db).some((other) => other !== owner && readConnection(db, other)?.account === account);
  if (!shared) await auth.revoke(owner);
}

/** Nothing to do when not connected. Throws, and forgets nothing, when the calendar asked to go cannot be deleted. */
export async function disconnectGoogle({ db, home, auth, owner, deleteCalendar }: Disconnect): Promise<void> {
  const connection = readConnection(db, owner);
  if (!connection) return;
  if (deleteCalendar && connection.dedicatedCalendarId) {
    if (connection.status === "auth_expired") {
      throw new GoogleError("auth_expired",
        "Google access has expired, so the calendar cannot be deleted. Connect again first, or disconnect without deleting it.");
    }
    await auth.calendar(owner).deleteCalendar(connection.dedicatedCalendarId);
  }
  await revoke(db, auth, owner, connection.account);
  db.transaction(() => {
    deleteConnectionData(db, owner);
    removeTokens(home, owner);
  }).immediate();
}
