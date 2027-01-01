/**
 * The policy of the page a custom app's frame shows in a browser (docs/internals/app-frames.md). A pure leaf: the gateway
 * serves the page with it, and so does the web UI's dev server. The dashboard asks it where the page can be framed.
 */

/** The page's file in the web build. */
export const APP_FRAME_FILE = "app-frame.html";

/** Whether an address asks for the page, in any spelling of it that a browser takes for the same. */
export function asksForAppFrame(pathname: string): boolean {
  try {
    return decodeURIComponent(pathname) === `/${APP_FRAME_FILE}`;
  } catch {
    return false;
  }
}

/** A host every browser takes in a policy. They take no IPv6 address there, and no name with an underscore. */
const PLAIN_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?$/;

/** Whether the page can be framed where the dashboard is open at this host. */
export const canFrameAt = (host: string): boolean => PLAIN_HOST.test(host);

/**
 * The page has an origin of its own wherever it is opened, and no network. The gateway is named by the host its reader reached
 * it at, as `'self'` is nothing to a sandboxed page in WebKit, and by both schemes, as a proxy in front does not always say
 * which. Without a plain one the page is framed by nobody.
 *
 * `'unsafe-eval'` costs nothing here: the page is there to run the app's code, and what holds that is what it cannot reach.
 */
export function appFramePolicy(host: string): string {
  const gateway = canFrameAt(host) ? [`http://${host}`, `https://${host}`] : [];
  const from = (at: string, ...more: string[]) => [...gateway.map((address) => address + at), ...more].join(" ") || "'none'";
  return [
    "sandbox allow-scripts allow-forms allow-modals",
    "default-src 'none'",
    `script-src ${from("/app-frame.js", "blob:", "'unsafe-eval'")}`,
    `style-src ${from("/assets/", "'unsafe-inline'")}`,
    "img-src data: blob:",
    "media-src data: blob:",
    `font-src ${from("/assets/", "data:")}`,
    "worker-src blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${from("")}`,
  ].join("; ");
}
