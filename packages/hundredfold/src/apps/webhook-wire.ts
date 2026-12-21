/** A webhook's request and reply as they cross between the gateway and the app's worker (contract §7b). */

export interface WebhookInput {
  method: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  /** Raw text; the worker parses it into `json` when it can. */
  body: string;
}

export interface WireReply {
  status: number;
  headers: Record<string, string>;
  body: string | null;
  /** `body` is bytes, as base64. */
  base64?: boolean;
}
