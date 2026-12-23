// A queue row's dispatch payload: what its turn runs on besides its text.
// Split out of `queue-item-registry.ts`, which owns the rows and is at its size limit.

/** What a turn runs on besides its text. */
export interface QueueDispatch {
  attachments: string[];
  speechDerived: boolean;
  /** The operator typed the row's text. Absent on a row that did not record it: the dispatch closure decides. */
  typed?: boolean;
  /** Voice instructions that ride the engine's prompt only (voice/envelope.ts); never the stored message. */
  voiceEnvelope?: string;
  /** The other operator messages a send-now folded into this row (queue-merge.ts). */
  foldedMessageIds?: string[];
}

/**
 * Null and empty are NOT the same thing here, and conflating them drops files.
 * Null means no payload was ever recorded for this row - a gateway delivery that
 * carries files records one, other notifications and the workflow and plugin
 * paths do not - so the dispatch closure still decides. An empty recorded payload means "this row runs with nothing extra",
 * which is what a message sent without a file must say, so that it never falls back
 * to whatever the dispatch closure captured.
 */
export function parseDispatchPayload(raw: string | null): QueueDispatch | null {
  if (raw === null) return null;
  const parsed = JSON.parse(raw) as Partial<QueueDispatch>;
  const folded = parsed.foldedMessageIds?.length ? { foldedMessageIds: parsed.foldedMessageIds } : {};
  const voice = typeof parsed.voiceEnvelope === "string" && parsed.voiceEnvelope ? { voiceEnvelope: parsed.voiceEnvelope } : {};
  const typed = typeof parsed.typed === "boolean" ? { typed: parsed.typed } : {};
  return { attachments: parsed.attachments ?? [], speechDerived: parsed.speechDerived === true, ...typed, ...voice, ...folded };
}

export function serializeDispatchPayload(dispatch: QueueDispatch | null): string | null {
  return dispatch === null ? null : JSON.stringify(dispatch);
}

/** The payload of a gateway-written row that runs with files. A row without any
 *  records none, which leaves its attachments to the dispatch closure. */
export function filesDispatchPayload(attachments: string[] | undefined): string | null {
  return attachments?.length ? serializeDispatchPayload({ attachments, speechDerived: false }) : null;
}
