import type { GoogleTransport } from "../http.js";

/** A stand-in for Google's token and Calendar endpoints. No test here touches the network. */

export const SECRETS = {
  clientSecret: "SECRET-client",
  code: "SECRET-code",
  access: "SECRET-access-1",
  access2: "SECRET-access-2",
  refresh: "SECRET-refresh-1",
  refresh2: "SECRET-refresh-2",
} as const;

export const ACCOUNT = "owner@example.com";

export interface FakeCall {
  method: string;
  url: URL;
  authorization: string | undefined;
  form?: URLSearchParams;
  json?: unknown;
  init: RequestInit;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
}

/** A reply, "unreachable" for a failed connection, or undefined to take the usual answer. */
export type FakeHandler = (call: FakeCall) => FakeReply | "unreachable" | undefined | Promise<FakeReply | "unreachable" | undefined>;

export async function allScopes(): Promise<string> {
  return (await import("../oauth.js")).GOOGLE_SCOPES.join(" ");
}

export const calendarList = (account: string = ACCOUNT) => ({
  items: [
    { id: account, summary: account, primary: true, accessRole: "owner" },
    { id: "team@group.example.com", summary: "Team", accessRole: "writer" },
  ],
});

async function usual(call: FakeCall): Promise<FakeReply> {
  if (call.url.hostname === "oauth2.googleapis.com") {
    const renewal = call.form?.get("grant_type") === "refresh_token";
    return {
      body: {
        access_token: renewal ? SECRETS.access2 : SECRETS.access,
        ...(renewal ? {} : { refresh_token: SECRETS.refresh }),
        expires_in: 3600,
        scope: await allScopes(),
        token_type: "Bearer",
      },
    };
  }
  if (call.url.pathname === "/calendar/v3/users/me/calendarList") return { body: calendarList() };
  return { status: 404, body: { error: { errors: [{ reason: "notFound" }] } } };
}

export class FakeGoogle {
  readonly calls: FakeCall[] = [];
  handler: FakeHandler = () => undefined;

  readonly transport: GoogleTransport = async (url, init) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const type = headers["content-type"];
    const call: FakeCall = {
      method: init.method ?? "GET",
      url: new URL(url),
      authorization: headers.authorization,
      ...(type === "application/x-www-form-urlencoded" ? { form: new URLSearchParams(init.body as string) } : {}),
      ...(type === "application/json" ? { json: JSON.parse(init.body as string) } : {}),
      init,
    };
    this.calls.push(call);
    const reply = (await this.handler(call)) ?? (await usual(call));
    // As `fetch` fails: with the address it tried in the message.
    if (reply === "unreachable") throw new TypeError(`fetch failed for ${url} with ${headers.authorization ?? init.body}`);
    const status = reply.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(reply.body ?? {}), { status });
  };

  tokenCalls(grant?: string): FakeCall[] {
    return this.calls.filter((call) => call.url.hostname === "oauth2.googleapis.com" && (!grant || call.form?.get("grant_type") === grant));
  }
}

export const isTokenCall = (call: FakeCall): boolean => call.url.hostname === "oauth2.googleapis.com";
