import { CronConnector } from "../connectors/cron/index.js";
import type { Connector, Session, Target } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { markSender, type Speaking } from "../sessions/connector-sender.js";

/** Sources whose turns have no originating chat channel to relay back into. `talk` is for stored
 *  rows: sessions the retired voice assistant opened keep that source. `app` is a custom app's side session. */
const NON_CONNECTOR_SOURCES = new Set(["web", "talk", "cron", "app"]);

/** Where a session's answer goes, marked with whose it is. */
function targetOf(connector: Connector, session: Speaking & { replyContext: Session["replyContext"] }): Target {
  const target = connector.reconstructTarget(session.replyContext!);
  markSender(target, session);
  return target;
}

/**
 * Relay a completed turn's assistant text back to the connector channel that
 * originated the session. Inbound connector messages reply through their own
 * surface, but turns started elsewhere (parent callbacks, cron follow-ups,
 * rate-limit resumes) otherwise never reach the channel. No-ops for web/cron
 * sources, empty text, or a missing connector/replyContext; errors are logged and
 * swallowed so delivery failure never breaks completion.
 */
export async function deliverConnectorReply(
  session: Pick<Session, "id" | "source" | "connector" | "replyContext"> & { employee?: string | null; sourceRef?: string },
  text: string,
  connectors: Map<string, Connector>,
): Promise<void> {
  if (!text || NON_CONNECTOR_SOURCES.has(session.source)) return;
  if (!session.connector || !session.replyContext) return;
  const connector = connectors.get(session.connector);
  if (!connector) {
    logger.warn(`Connector reply dropped for session ${session.id}: no connector registered as "${session.connector}"`);
    return;
  }
  try {
    await connector.replyMessage(targetOf(connector, session), text);
  } catch (err) {
    logger.warn(
      `Connector reply delivery failed for session ${session.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Send a scheduled job's answer where the job delivers, for a fire that is finished or run again from the web side (a
 * gateway restart cut it off, or it restarts after a sign-in). The fire's own turn would have sent it through the job's
 * connector. No-op for a job that delivers nowhere.
 */
export async function deliverCronAnswer(session: Pick<Session, "id" | "transportMeta" | "replyContext"> & { employee?: string | null }, text: string, connectors: Map<string, Connector>): Promise<void> {
  const { deliveryConnector: connector, deliveryChannel: channel } = session.transportMeta ?? {};
  if (!text || typeof connector !== "string" || typeof channel !== "string") return;
  const cron = new CronConnector(connectors, { connector, channel });
  try {
    const target = cron.reconstructTarget({ ...session.replyContext, channel });
    if (session.employee) target.sentBy = { employee: session.employee, session: session.id };
    await cron.replyMessage(target, text);
  } catch (err) {
    logger.warn(`Scheduled answer not delivered for session ${session.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
