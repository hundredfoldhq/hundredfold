/**
 * The policy of the page a custom app's frame shows in a browser (docs/internals/app-frames.md). A pure leaf: the gateway
 * serves the page with it, and so does the web UI's dev server.
 */

/** The page's file in the web build. */
export const APP_FRAME_FILE = "app-frame.html";

/** A host that can stand in a policy as it is. */
const PLAIN_HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?$/;

/**
 * The page has an origin of its own wherever it is opened, and no network. The gateway is named by the host its reader reached
 * it at, as `'self'` is nothing to a sandboxed page in WebKit, and by both schemes, as a proxy in front does not always say
 * which. Without a plain one the page is framed by nobody.
 *
 * `'unsafe-eval'` costs nothing here: the page is there to run the app's code, and what holds that is what it cannot reach.
 */
export function appFramePolicy(host: string): string {
  const gateway = PLAIN_HOST.test(host) ? [`http://${host}`, `https://${host}`] : [];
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
