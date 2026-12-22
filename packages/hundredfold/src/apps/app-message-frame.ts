import { APP_MESSAGE_KIND, fullMessageMeta } from "../shared/full-message.js";
import type { SessionDeliveryPayload } from "../shared/types.js";

/** How what an app sends into a session is written, so that neither the agent nor a reader takes it for the operator's own
 *  words. Nothing an app wrote starts the prompt, so it cannot be read as a command either. */

const OPENING = "📦 Message from the app ";
const ATTRIBUTION = "(sent by the app, not typed by the operator):";
const MAX_NAME_LENGTH = 80;

export interface AppSender {
  id: string;
  /** What the app calls itself. */
  name: string;
}

export function frameAppMessage(app: AppSender, text: string): SessionDeliveryPayload {
  const name = app.name.replace(/[\p{Cc}\p{Zl}\p{Zp}"\s]+/gu, " ").trim().slice(0, MAX_NAME_LENGTH) || app.id;
  const called = name === app.id ? `"${app.id}"` : `"${name}" (${app.id})`;
  return {
    message: `${OPENING}${called} ${ATTRIBUTION}\n\n${text}`,
    displayMessage: `📦 ${name}: ${text}`,
    meta: { kind: APP_MESSAGE_KIND, fromLabel: name, ...fullMessageMeta(text) },
  };
}

export function isAppMessagePrompt(content: string): boolean {
  return content.startsWith(OPENING) && content.includes(ATTRIBUTION);
}
