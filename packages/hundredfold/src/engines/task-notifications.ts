import { redactLargeText } from "../shared/redact.js";

/** The notification body without its `<event>` blocks: an event is a Monitor's command output, which can
 *  say anything, `<status>` included, so only the CLI's own tags may be read as an ending. */
function withoutEvents(body: string): string {
  return body.replace(/<event>[\s\S]*?<\/event>/g, "");
}

/** Task ids of the finished background tasks announced by the
 *  `<task-notification>` blocks in `text`. A notification without a `<status>`
 *  (a Monitor's per-event notice) is not an ending. Its own module so the
 *  proxy and the engine's hook path share it, and a test that mocks the proxy
 *  does not take it away from the engine. */
export function finishedTaskNotificationIds(text: string): string[] {
  const ids: string[] = [];
  for (const [, body] of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const id = /<task-id>([^<\s]+)<\/task-id>/.exec(body)?.[1];
    if (id && /<status>[^<]+<\/status>/.test(withoutEvents(body))) ids.push(id);
  }
  return ids;
}

/** A Monitor's event as its `<task-notification>` carries it. */
export interface MonitorEventNotice {
  taskId: string;
  /** The last non-empty line of the event, trimmed, at most 300 characters. */
  line: string | null;
  /** The Monitor's timeout elapsed: the CLI says so as one more event, not as a status. */
  expired: boolean;
}

const EVENT_LINE_MAX = 300;
/** The CLI's two wordings of a timeout notice (2.1.300): "[Monitor expired after …]" when its timeouts
 *  are bounded, "[Monitor timed out — re-arm if needed.]" otherwise. A reworded notice falls back on
 *  the deadline the store keeps from the Monitor's own timeout. */
const MONITOR_EXPIRED = /^\[Monitor (?:expired after|timed out)\b/;

/** The last line of `text` that is not empty, trimmed. */
function lastLine(text: string): string | null {
  return text.split("\n").map((part) => part.trim()).filter(Boolean).at(-1) ?? null;
}

/**
 * An event's last line as the session's waits show it. The event is redacted before the line is taken out: one before
 * it can say that it holds a secret. The CLI's own notice holds none, and has to be told whatever stands before it.
 */
function shownLine(event: string): Pick<MonitorEventNotice, "line" | "expired"> {
  const last = lastLine(event);
  const expired = last !== null && MONITOR_EXPIRED.test(last);
  const line = expired ? redactLargeText(last) : lastLine(redactLargeText(event));
  return { line: line?.slice(0, EVENT_LINE_MAX) ?? null, expired };
}

/** The Monitor events announced by the `<task-notification>` blocks in `text`: the blocks with no
 *  `<status>` (an ending is `finishedTaskNotificationIds`' business). */
export function monitorEventNotices(text: string): MonitorEventNotice[] {
  const notices: MonitorEventNotice[] = [];
  for (const [, body] of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const taskId = /<task-id>([^<\s]+)<\/task-id>/.exec(body)?.[1];
    if (!taskId || /<status>[^<]+<\/status>/.test(withoutEvents(body))) continue;
    const event = [...body.matchAll(/<event>([\s\S]*?)<\/event>/g)].at(-1)?.[1] ?? "";
    notices.push({ taskId, ...shownLine(event) });
  }
  return notices;
}
