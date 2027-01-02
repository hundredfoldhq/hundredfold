/**
 * Every decision the gateway takes on a part of a path, where the path is not written whole at that place, and why no route
 * can hide in it (access-inventory.ts). A route picked by a prefix and a variable, or by a piece cut from the path, shows
 * up here as a new line, which fails the access test until the route it leads to is listed in access-routes.ts.
 */

const TABLE = "a pattern from a table, whose paths are read where the table writes them";
const TARGET = "refuses a request target that is no path, whatever the route";
const PUBLIC = "the list of public paths, each written whole";
const BASE = "built from a base that is written whole, as is each route under it";
const OUTSIDE = "an address of somebody else's server, not a path this gateway serves";
const STATIC = "static files of the web app, served to anybody: no chat is in them";

const at = (why: string, file: string, ...decisions: string[]): Array<[string, string]> => decisions.map((text) => [`${file} :: ${text}`, why]);

export const DECISIONS: ReadonlyMap<string, string> = new Map([
  ...at("which reads of a stored file name it by its path, the two paths written whole", "calendar/privacy/file-access.ts",
    "PATH_READS.includes(pathname)", "PATH_READS.includes(route.pathname)"),
  ...at("which replies have department names taken out, each under a prefix written whole", "gateway/hidden-department-names.ts",
    "route.pathname === prefix", "route.pathname.startsWith(`:x/`)"),
  ...at("a message or file write, each written whole above", "gateway/private-session-gate.ts", "matchRoute(write, route.pathname)"),
  ...at(TABLE, "accounts/member-calendar-routes.ts", "matchRoute(pattern, pathname)"),
  ...at(TABLE, "memory/routes.ts", "matchRoute(route.pattern, pathname)"),
  ...at("a memory answer is not recorded as naming anything: no chat that has read a note saves an entry (memory/routes.ts)",
    "gateway/private-mark-recorder.ts", 'route.pathname.split("/")[2] === "memory"'),
  ...at(TABLE, "notes/human/routes.ts", "matchRoute(path, pathname)"),
  ...at("a table of handlers by whole path, each path a key of it", "accounts/routes-public.ts", "ROUTES[ctx.route.pathname]"),
  ...at("reads one value of a query by hand: no part of a path", "gateway/files.ts",
    'decodeURIComponent(rawKey.replace(/\\+/g, " ")) === name', 'part.indexOf("=")', "rawKey === name"),
  ...at("the two files a phone reads, a table by whole path", "gateway/app-links.ts", "FILES[pathname]"),
  ...at("which of the account's devices in the path is the asker's own", "gateway/api.ts", "currentDevice === deviceId"),
  ...at("refuses a path an app's search result links to, and serves none", "apps/search-results.ts",
    "UNSAFE_CHARS.test(decoded)", 'step === "."', 'step === ".."'),
  ...at(TABLE, "accounts/member-routes.ts", "matchRoute(candidate.pattern, route.pathname)"),
  ...at(TABLE, "accounts/routes-table.ts", "matchRoute(route.pattern, ctx.route.pathname)"),
  ...at(TABLE, "calendar/routes.ts", "matchRoute(candidate.pattern, route.pathname)"),
  ...at(TABLE, "gateway/apps-api.ts", "matchRoute(route, pathname)", 'matchRoute(head.join("/"), parts.slice(0, head.length).join("/"))'),
  ...at(TABLE, "gateway/control-plane-routes.ts", "matchRoute(route, pathname)", "pathname.startsWith(route.slice(0, - 1))", "route === pathname"),
  ...at(TABLE, "gateway/decision-api.ts", "matchRoute(pattern, route.pathname)"),
  ...at(TABLE, "gateway/department-scope/rules.ts", "matchRoute(row.route, pathname)", "routePattern(route).test(pathname)"),
  ...at(TABLE, "gateway/held-router.ts", "matchRoute(route.pattern, pathname)"),
  ...at(TABLE, "gateway/private-mark-recorder.ts", "pathname.startsWith(prefix)"),
  ...at(TABLE, "gateway/private-notice.ts", "route.pathname.startsWith(prefix)"),
  ...at(TABLE, "gateway/private-read-filter.ts", "matchRoute(pattern, pathname)"),
  ...at(TABLE, "gateway/private-session-gate.ts", "matchRoute(route, pathname)"),
  ...at(TABLE, "gateway/private-todo-gate.ts", "matchRoute(candidate.route, route.pathname)", "matchRoute(named, route.pathname)"),
  ...at(TABLE, "gateway/project-ref-request.ts", "LIST_ROUTES.has(route.pathname)", "matchRoute(pattern, route.pathname)"),
  ...at(TABLE, "gateway/projects-api.ts", "matchRoute(route, pathname)"),
  ...at(TABLE, "gateway/queue-routes.ts", "matchRoute(route.pattern, pathname)"),
  ...at(TABLE, "gateway/remote-mcp/rules.ts", "matchRoute(route, pathname)"),
  ...at(TABLE, "gateway/sprints-api.ts", "matchRoute(pattern, route.pathname)"),
  ...at("compares one segment of a pattern with the same segment of a path", "gateway/route-helpers.ts", "patternParts[i] !== pathParts[i]"),
  ...at(TARGET, "accounts/member-router.ts", "/[\\x00-\\x1f\\\\]/.test(rawTarget)", 'rawTarget.startsWith("/")', 'rawTarget.startsWith("//")'),
  ...at(TARGET, "gateway/api.ts", "/[\\x00-\\x1f\\\\]/.test(rawTarget)", 'rawTarget.startsWith("/")', 'rawTarget.startsWith("//")'),
  ...at(TARGET, "gateway/held-router.ts", "/[\\x00-\\x1f\\\\]/.test(raw)", 'raw.startsWith("/")', 'raw.startsWith("//")'),
  ...at(TARGET, "gateway/request-authority.ts", 'parsed.pathname === "/"'),
  ...at(PUBLIC, "accounts/public-paths.ts", "PUBLIC_ACCOUNT_POST_PATHS.includes(pathname)"),
  ...at(PUBLIC, "gateway/api.ts", "PUBLIC_ACCOUNT_POST_PATHS.includes(pathname)"),
  ...at(BASE, "gateway/apps-api.ts", "route.pathname === LIST_ROUTE", "route.pathname.startsWith(`:x/`)"),
  ...at(BASE, "gateway/apps-shared-ws.ts", "APP_ID_PATTERN.test(id)", "SHARED_PATH.exec(pathname)"),
  ...at(BASE, "gateway/board-walk-api.ts", "route.pathname.startsWith(TURN_TOOL_PREFIX)"),
  ...at(BASE, "gateway/claude-dated-reset-api.ts", "matchRoute(`:x/:id`, pathname)", "pathname === BASE", "pathname === `:x/auto-use`"),
  ...at("the caller's own session's route, built from its id", "gateway/department-scope/gate.ts",
    "pathname === `:x/messages`", "pathname === `:x/transcript`", "pathname === own"),
  ...at("splits /api/heartbeats by hand: both pieces are written here", "gateway/heartbeat-api.ts", 'parts[0] !== "api"', 'parts[1] !== "heartbeats"'),
  ...at("tells a list of a chat's children from one chat, both listed", "gateway/held/chats.ts", 'held.route.pathname.endsWith("/children")'),
  ...at("the methods a route takes, not a path", "gateway/personal-employees-api.ts", "wanted.includes(method)"),
  ...at("written whole", "gateway/todo-done-archive-api.ts", "route.pathname !== ARCHIVE_DONE_SESSIONS_PATH"),
  ...at("the connector's one path, written whole", "gateway/remote-mcp/http.ts", "PRM_PATHS.has(pathname)", "pathname !== REMOTE_MCP_PATH"),
  ...at("the webhooks' prefix: what follows is a secret that names the hook", "gateway/request-handler.ts", "req.url.startsWith(HOOKS_PREFIX)"),
  ...at(STATIC, "gateway/request-handler.ts", 'url === "/"', 'url === "/index.html"'),
  ...at(STATIC, "gateway/server.ts", 'urlPath.startsWith("/assets/")'),
  ...at(STATIC, "shared/app-frame-policy.ts", "decodeURIComponent(pathname) === `/:x`"),
  ...at("the voice socket's own address, written whole", "voice/paths.ts", "query !== void 0", 'requestUrl.split("?")[0].match(VOICE_PATH)'),
  ...at(OUTSIDE, "calendar/google/oauth.ts", "url.pathname === CALLBACK_PATH"),
  ...at(OUTSIDE, "connectors/telegram/auth-support.ts", 'URL(value).pathname === "/callback"', 'url.pathname !== "/callback"'),
]);

/**
 * Every regular expression the gateway matches a path with, one by one: one with a choice in it could serve a route that
 * no list names while matching one that a list does.
 */
export const PATTERNS: ReadonlyMap<string, string> = new Map([
  ...at("an app's shared socket", "gateway/apps-shared-ws.ts", "/^\\/api\\/apps\\/([^/]+)\\/shared$/"),
  ...at("one shared file, and what is known of it", "gateway/files.ts", "/^\\/api\\/files\\/([^/]+)\\/meta$/", "/^\\/api\\/files\\/([^/]+)$/"),
  ...at("the two sockets of one chat, for the gate", "gateway/private-session-gate.ts", "/^\\/ws\\/(?:pty|voice)\\/([^/]+)$/"),
  ...at("a chat's terminal socket", "gateway/server.ts", "/^\\/ws\\/pty\\/([^/]+)$/"),
  ...at("a person's note, live", "notes/human/socket.ts", "/^\\/ws\\/human-notes\\/([^/?]+)(?:\\?.*)?$/"),
  ...at("a shared file a chat's record names, for its inspector", "gateway/session-inspector-api.ts", "/^\\/api\\/files\\/[A-Za-z0-9_-]{1,128}$/"),
  ...at("a stored file's address written in an agents' note, looked for in its text and serving nothing", "notes/human/copy-pictures.ts",
    "/\\/api\\/files\\/([A-Za-z0-9_-]{1,128})(?:\\?(?:inline|download)=1)?/g"),
  ...at("a chat's voice socket", "voice/paths.ts", "/^\\/ws\\/voice\\/([^/]+)$/"),
]);
