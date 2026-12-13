// v3 SAMPLE DATA: product-faithful extras on top of data.mjs. Invented content only.
// Both v3 concepts render exactly this, so they compare like for like. See PRODUCT.md.
import * as base from "./data.mjs";
export * from "./data.mjs";

// Employee avatars are user-chosen emoji in the product (content, not UI icons).
export const avatar = { sam: "🧭", iris: "🦉", tomas: "🛠️", kavya: "🐙", bram: "🦫", noor: "🔎", lena: "🌿", oskar: "📮", pia: "🧾", elio: "🧪", wen: "📊" };

// Desktop rail, in product order. screen = mocked screen id or null.
export const rail = [
  { id: "chat", label: "Chat", screen: "chat" },
  { id: "todos", label: "Todos", screen: "board" },
  { id: "notes", label: "Notes", screen: null },
  { id: "org", label: "Organization", screen: "org" },
  { id: "cron", label: "Cron", screen: "utility" },
  { id: "limits", label: "Limits", screen: "limits" },
  { id: "dispatch", label: "Auto-Dispatch", screen: null },
  { id: "hooks", label: "Hooks", screen: null },
  { id: "activity", label: "Activity", screen: null },
  { id: "skills", label: "Skills", screen: null },
  { id: "settings", label: "Settings", screen: "settings" },
];
export const mobileTabs = [
  { id: "chat", label: "Chat", screen: "m-chat" },
  { id: "todos", label: "Todos", screen: "m-board" },
  { id: "notes", label: "Notes", screen: null },
  { id: "more", label: "More", screen: null },
];

// Chat list. status: running | stalled | limit | error | background | unread | read
export const chatList = {
  modes: ["Focused", "All", "Tree"], mode: "All",
  sections: [
    { title: "Pinned", rows: [
      { id: "s7", title: "Weekly status for Iris", who: "iris", dept: null, status: "read", pinned: true },
    ]},
    { title: "Today", rows: [
      { id: "s1", title: "Nightly export streaming", who: "kavya", dept: "PLT", status: "running", active: true },
      { id: "s2", title: "Triage digest missing weekends", who: "oskar", dept: "SUP", status: "unread" },
      { id: "s3", title: "Printer template migration plan", who: "tomas", dept: "PLT", status: "stalled" },
      { id: "s9", title: "Regression fixture for PLT-214", who: "bram", dept: "PLT", status: "running" },
      { id: "s4", title: "Refund macros: wording review", who: "pia", dept: "SUP", status: "limit" },
    ]},
    { title: "Yesterday", rows: [
      { id: "s5", title: "Route optimiser benchmark setup", who: "elio", dept: "RSH", status: "error" },
      { id: "s6", title: "Timezone drift root cause", who: "bram", dept: "PLT", status: "read" },
    ]},
    { title: "Older", collapsed: true, count: 14, rows: [] },
    { title: "Team", rows: [
      { id: "t1", title: "Noor Haddad", who: "noor", dept: "PLT", status: "background", team: 3 },
      { id: "t2", title: "Lena Marsh", who: "lena", dept: "SUP", status: "read", team: 5 },
      { id: "t3", title: "Wen Zhao", who: "wen", dept: "RSH", status: "read", team: 0, startChat: true },
    ]},
  ],
};

// The chat screen's work area: two panes side by side (a user split).
// Left pane: chat s1 active, Todos board tab pinned, a preview file tab (italic).
// Right pane: the Todo PLT-214 tab active (Activity sub-tab shown), and a second chat.
export const panes = [
  { id: "p1", focused: true, tabs: [
    { kind: "todos", title: "Todos", pinned: true },
    { kind: "chat", title: "Nightly export streaming", who: "kavya", status: "running", active: true },
    { kind: "file", title: "stream.ts", path: "src/export/stream.ts", preview: true },
  ]},
  { id: "p2", tabs: [
    { kind: "todo", title: "PLT-214", active: true, subTab: "activity" },
    { kind: "chat", title: "Triage digest missing weekends", who: "oskar", status: "unread" },
  ]},
];
// Drag-to-split state for the chat-solo screen: a chat row is being dragged onto the right edge.
export const dragSplit = { dragging: "Regression fixture for PLT-214", edge: "right", hint: "Drop to split right" };

// An earlier, completed turn: folded behind a summary, answer outside the fold.
export const earlierTurn = {
  user: { who: "sam", time: "10:58", text: "Can you get a regression fixture going for the 60k tenant while you look at the retry path?" },
  fold: { summary: "Worked for 7m · 6 tools · 3 teammates", tools: 6, teammates: 3, duration: "7m" },
  delegation: { to: "bram", title: "Regression fixture for PLT-214", state: "Working", note: "Building a 60k-row fixture from the anonymised staging dump" },
  answer: "Bram is building the 60k-row fixture in parallel. I reproduced the timeout locally: the job loads every row before writing. Switching it to keyset pages next.",
  actions: ["Copy", "Read aloud", "Retry"],
};
// The running turn is base.chat.messages; while it runs it is NOT folded.
export const composer = {
  placeholder: "Queue another message...",
  mode: "Queue", modes: ["Queue", "Send now"], hint: "Alt+Enter flips",
  model: "Sonnet", effort: "High", fallback: "Haiku",
  context: { used: 62, window: "200k", usedTokens: "124k", autoCompact: "at 80%" },
  queuedCount: 1,
  status: "1 teammate working",
  slash: ["/new", "/status", "/compact", "/release-notes"],
};
// Thread Peek: opens from the delegation card (480px panel from the right).
export const threadPeek = {
  who: "bram", title: "Regression fixture for PLT-214", state: "Working",
  lines: [
    { kind: "user", text: "From Kavya: build a 60k-row fixture from the anonymised staging dump and add it to export/stream tests." },
    { kind: "tool", text: "Read  fixtures/README.md" },
    { kind: "tool", text: "Bash  pnpm fixtures:anonymise --rows 61400" },
    { kind: "text", text: "Fixture generated: 61,400 rows, 38 MB. Adding it to the regression suite now." },
  ],
};
// File tab content (stream.ts, preview tab).
export const fileTab = { path: "src/export/stream.ts", lines: [
  "export async function* streamRows(tenant: Tenant, pageSize = PAGE_SIZE) {",
  "  let cursor: Cursor | null = null",
  "  do {",
  "    const page = await fetchPage(tenant, { after: cursor, limit: pageSize })",
  "    yield* page.rows",
  "    cursor = page.next",
  "  } while (cursor)",
  "}",
]};

// ---------- Board (product columns) ----------
export const boardColumns = [
  { id: "todo", label: "To do", from: "backlog", add: true },
  { id: "blocked", label: "Blocked", from: "blocked" },
  { id: "progress", label: "In progress", from: "executing" },
  { id: "review", label: "In review", from: "in_review" },
];
export const closedRail = { label: "Closed", from: "done", count: 2, groups: ["Done 2", "Cancelled 0"] };
export const board = {
  name: "Everything", lenses: ["Attention", "Everything"], attentionBadge: 3,
  open: 12, blocked: 1,
  filters: ["Person: Anyone", "Agent", "Label", "Sprint: Sprint 24"],
  sprint: { name: "Sprint 24", dates: "Dec 9 – Dec 20", goal: "Exports finish under 6 minutes for every tenant", open: 9, action: "Complete" },
  showSubTodos: false,
};
// Card row 4: cost per Todo (USD), keyed by id. Missing = not shown.
export const todoCost = { "PLT-214": "$3.12", "PLT-219": "$0.94", "PLT-226": "$1.40", "PLT-228": "$2.05", "PLT-205": "$4.61", "SUP-88": "$0.38", "RSH-31": "$1.77", "PLT-198": "$2.20", "SUP-79": "$0.12" };
// Agent (the AI employee working it) vs Person (a human owner). Product shows both as circles.
export const todoPerson = { "PLT-226": "sam", "SUP-79": "sam" };

// ---------- Todo detail (tabs: the operator asked for tabs with quick switching) ----------
export const todoTabs = [
  { id: "overview", label: "Overview" },
  { id: "activity", label: "Activity", count: 6 },
  { id: "subtasks", label: "Sub-tasks", count: "3/5" },
  { id: "sessions", label: "Sessions", count: 3 },
  { id: "files", label: "Files", count: 2 },
];
export const todoExtra = {
  board: "Everything", crumbs: ["Everything", "PLT-214"],
  statusElapsed: "In progress · 2d 4h",
  agent: "kavya", person: "sam",
  attachments: [{ name: "staging-timeout.log", size: "84 KB" }, { name: "memory-profile.png", size: "212 KB" }],
  dispatch: { heldBy: "kavya", actions: ["Open", "Detach"] }, autoStart: true,
  sessions: [
    { who: "kavya", title: "Nightly export streaming", state: "Working", depth: 0 },
    { who: "bram", title: "Regression fixture for PLT-214", state: "Working", depth: 1 },
    { who: "noor", title: "Review pass", state: "Finished", depth: 1, badge: "reviewer" },
  ],
  spend: "$3.12",
  runs: [
    { when: "Dec 11, 16:20", outcome: "Completed", handoff: { Verified: "Keyset pagination: peak memory 1.9 GB → 210 MB", Changed: "src/export/stream.ts, src/export/config.ts", "Residual risk": "Retry path rewrites rows; column order can shift" } },
    { when: "Dec 13, 11:42", outcome: "Running" },
  ],
  whispers: ["Tomas set priority to High · Dec 9", "Sprint 24 added · Dec 9", "Label export added · Dec 10"],
  composerHint: "Comment… ⇧↩ for a new line",
};

// ---------- ⌘K palette ----------
export const palette = {
  query: "export",
  groups: [
    { kind: "Todos", rows: [{ id: "PLT-214", title: "Nightly export times out on large tenants", meta: "In progress · Kavya" }, { id: "SUP-79", title: "Customer asks: can we export invoices as CSV?", meta: "In review · Lena" }] },
    { kind: "Sessions", rows: [{ id: "s1", title: "Nightly export streaming", meta: "Kavya · running" }] },
    { kind: "Cron", rows: [{ id: "c1", title: "Nightly export", meta: "Every day 02:00 · failed last run" }] },
    { kind: "Pages", rows: [{ id: "p", title: "Settings › Sessions", meta: "Page" }] },
  ],
  selected: "PLT-214",
  commands: ["> assign", "> move", "> run", "> new"],
};

// Settings (product order). General is not a section in the product: Appearance leads.
export const settingsV3 = {
  sections: ["Appearance", "Branding", "Pairing", "People", "Keyboard Shortcuts", "Gateway Configuration", "Engine Configuration", "Engine Fallbacks", "Sessions", "Connectors", "Voice", "Plugins", "Reset"],
  appearance: { theme: "System", accents: ["Blue", "Violet", "Green", "Orange", "Pink", "Graphite"], accent: "Blue" },
  branding: { company: "Brightline Freight", prefix: "BF", language: "English (UK)" },
  fallbacks: ["Claude · primary", "Claude · overflow", "Codex"],
  saveStatus: "Saved",
};
export const limitsV3 = base.limits;
