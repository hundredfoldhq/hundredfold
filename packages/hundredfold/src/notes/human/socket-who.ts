/**
 * Who is at the other end of a note's live connection, asked again for as long as it is open (specs/025-notes-canvas:
 * FR-019, SC-010). The upgrade request says who it was, and this says who that still is. Nothing here keeps a sign-in
 * alive: an open page is not a person using the gateway.
 */
import type { Database } from "better-sqlite3"
import type { IncomingMessage } from "node:http"
import { sessionUser } from "../../accounts/member-sockets.js"
import type { AccountsRuntime } from "../../accounts/runtime.js"
import { personSlots } from "../../calendar/privacy/readable.js"
import { hasGatewayBearerAuth, verifiedAuthDeviceId } from "../../gateway/auth.js"
import { appReader, type ActionRequest } from "./access.js"

export interface Who {
  /** The person slots now: null once signed out, and none for whatever is not a person's own app. */
  slots(): readonly string[] | null
}

/** What of the gateway's configuration counts, as it is at the moment of asking. */
export interface SignIn {
  db: () => Database
  home: string
  gatewayAuthToken: string | undefined
  accounts: AccountsRuntime
  signInRequired: () => boolean
  sameOriginBrowser: (req: IncomingMessage) => boolean
}

const request = (signIn: SignIn, req: IncomingMessage, sameOriginBrowser: boolean): ActionRequest => ({
  req, home: signIn.home, gatewayAuthToken: signIn.gatewayAuthToken, accounts: signIn.accounts,
  signInRequired: signIn.signInRequired(), sameOriginBrowser, upgrade: true,
})

/**
 * Who the upgrade request is from, as of now. Whether a browser of this origin made it is asked at once and held: part
 * of the answer is read off the connection, which is gone when what was last typed is still being applied.
 */
function asking(signIn: SignIn, req: IncomingMessage): () => readonly string[] {
  const sameOrigin = signIn.sameOriginBrowser(req)
  return () => {
    const reader = appReader(signIn.db(), request(signIn, req, sameOrigin))
    return reader.kind === "person" ? reader.slots : []
  }
}

/** Whether a request that is nobody's came with nothing that says who it is. */
const isSignedOut = (signIn: SignIn, { headers }: IncomingMessage): boolean => signIn.signInRequired()
  && verifiedAuthDeviceId(headers, signIn.home) === undefined && !hasGatewayBearerAuth(headers, signIn.gatewayAuthToken)

/** Anybody but a board member: their sign-in is read again each time. */
export function operatorSide(signIn: SignIn, req: IncomingMessage): Who {
  const slotsNow = asking(signIn, req)
  return {
    slots() {
      const slots = slotsNow()
      return slots.length === 0 && isSignedOut(signIn, req) ? null : slots
    },
  }
}

/** A board member, by the session that opened the socket. */
export function member(signIn: SignIn, req: IncomingMessage, sessionId: string): Who {
  const atTheApp = asking(signIn, req)().length > 0
  return {
    slots() {
      if (!atTheApp) return []
      const userId = signIn.signInRequired() ? sessionUser(signIn.db(), sessionId) : undefined
      return userId === undefined ? null : personSlots(signIn.db(), userId)
    },
  }
}
