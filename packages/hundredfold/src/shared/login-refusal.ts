/**
 * Whether a failed turn's error says the engine's LOGIN was refused. Narrower
 * than the retry classifier's auth class on purpose: that one also matches any
 * mention of "credential" or "oauth", which is right for "do not retry" and
 * wrong for "wake the operator". It wants the shape of a refusal (an HTTP 401, an
 * invalid API key, "not logged in", "please sign in"), not a bare word a tool's output
 * can carry ("session expired, resuming", "token expired for git", "401 rows"). A 403
 * is left out too: it is usually a model or region the account may not use, not a dead login.
 */
const LOGIN_REFUSAL_RE = /\b(?:HTTP|status)(?:\s+code)?\s*[:=]?\s*401\b|\b401\s+unauthori[sz]ed\b|\b(?:invalid|incorrect|revoked)\s+api[ _-]?key\b|\binvalid_api_key\b|\bnot (?:logged|signed) in\b|\bplease\s+(?:run\s+\S+\s+)?(?:log|sign)\s?in\b|\bauthentication_failed\b/i;

/** Claude Code said it is signed out before a turn was sent to it. The words are what the login watch and the retry guards go by. */
export class ClaudeSignedOutError extends Error {
  static readonly WORDS = "Claude Code is not signed in";

  constructor(configDir?: string) {
    const account = configDir ? ` for the account in ${configDir}` : "";
    const env = configDir ? `CLAUDE_CONFIG_DIR=${/\s/.test(configDir) ? JSON.stringify(configDir) : configDir} ` : "";
    super(`${ClaudeSignedOutError.WORDS}${account}. On the computer Hundredfold runs on, run \`${env}claude auth login\`, then send your message again.`);
    this.name = "ClaudeSignedOutError";
  }
}

export function isLoginRefusal(error: string | null | undefined): boolean {
  return typeof error === "string" && LOGIN_REFUSAL_RE.test(error);
}
