// Shared SAMPLE DATA. Invented names and content only. Every concept renders exactly this.
export const brand = { name: "Hundredfold", short: "H" };
export const me = { name: "Sam Okafor", initials: "SO", role: "Operator" };

// Primary navigation (concepts choose how to lay it out). `screen` = mock screen id (or null if not mocked).
export const nav = [
  { id: "chat", label: "Chat", screen: "chat", badge: 2 },
  { id: "todos", label: "Todos", screen: "board", badge: 5 },
  { id: "org", label: "Org", screen: "org" },
  { id: "cron", label: "Cron", screen: "utility" },
  { id: "limits", label: "Limits", screen: "utility" },
  { id: "notes", label: "Notes", screen: null },
  { id: "skills", label: "Skills", screen: null },
  { id: "logs", label: "Logs", screen: null },
  { id: "settings", label: "Settings", screen: "settings" },
];

export const departments = [
  { id: "platform", name: "Platform", color: "blue", prefix: "PLT" },
  { id: "support", name: "Support", color: "green", prefix: "SUP" },
  { id: "research", name: "Research", color: "violet", prefix: "RSH" },
];

// status: active (turn running) | idle | blocked | offline
export const people = [
  { id: "sam", name: "Sam Okafor", initials: "SO", role: "Operator", dept: null, rank: "operator", status: "active", human: true },
  { id: "iris", name: "Iris Vandermeer", initials: "IV", role: "Chief of Staff", dept: null, rank: "executive", status: "active", model: "Opus", reportsTo: "sam" },
  { id: "tomas", name: "Tomas Reyes", initials: "TR", role: "Platform Lead", dept: "platform", rank: "manager", status: "active", model: "Opus", reportsTo: "iris" },
  { id: "kavya", name: "Kavya Nair", initials: "KN", role: "Senior Developer", dept: "platform", rank: "senior", status: "active", model: "Sonnet", reportsTo: "tomas" },
  { id: "bram", name: "Bram Holloway", initials: "BH", role: "Developer", dept: "platform", rank: "junior", status: "idle", model: "Sonnet", reportsTo: "tomas" },
  { id: "noor", name: "Noor Haddad", initials: "NH", role: "QA Reviewer", dept: "platform", rank: "senior", status: "blocked", model: "Sonnet", reportsTo: "tomas" },
  { id: "lena", name: "Lena Marsh", initials: "LM", role: "Support Lead", dept: "support", rank: "manager", status: "idle", model: "Sonnet", reportsTo: "iris" },
  { id: "oskar", name: "Oskar Lindqvist", initials: "OL", role: "Triage Agent", dept: "support", rank: "junior", status: "active", model: "Haiku", reportsTo: "lena" },
  { id: "pia", name: "Pia Castellanos", initials: "PC", role: "Escalations", dept: "support", rank: "senior", status: "idle", model: "Sonnet", reportsTo: "lena" },
  { id: "elio", name: "Elio Bianchi", initials: "EB", role: "Research Lead", dept: "research", rank: "manager", status: "idle", model: "Opus", reportsTo: "iris" },
  { id: "wen", name: "Wen Zhao", initials: "WZ", role: "Analyst", dept: "research", rank: "senior", status: "offline", model: "Sonnet", reportsTo: "elio" },
];

// ---------- Todos ----------
// status: backlog | executing | blocked | in_review | done. priority 0 urgent .. 3 low
export const todos = [
  { id: "PLT-214", title: "Nightly export times out on large tenants", status: "executing", priority: 1, assignee: "kavya", dept: "platform", labels: ["bug", "export"], due: "Dec 16", comments: 6, sub: [3, 5] },
  { id: "PLT-219", title: "Add idempotency keys to the shipment webhook", status: "executing", priority: 2, assignee: "bram", dept: "platform", labels: ["api"], due: null, comments: 2, sub: [1, 4] },
  { id: "PLT-221", title: "Retry budget for carrier rate lookups", status: "backlog", priority: 2, assignee: "kavya", dept: "platform", labels: ["reliability"], due: null, comments: 0, sub: null },
  { id: "PLT-223", title: "Replace hand-rolled pagination in the audit log", status: "backlog", priority: 3, assignee: null, dept: "platform", labels: ["refactor"], due: null, comments: 1, sub: null },
  { id: "PLT-226", title: "Migrate label printer templates to the new renderer", status: "blocked", priority: 1, assignee: "tomas", dept: "platform", labels: ["migration"], due: "Dec 18", comments: 4, sub: [2, 6], blockedOn: "Sam: confirm printer model list" },
  { id: "PLT-228", title: "Rate-limit headers on public endpoints", status: "in_review", priority: 2, assignee: "kavya", dept: "platform", labels: ["api", "docs"], due: null, comments: 3, sub: [4, 4], pr: "#482" },
  { id: "PLT-205", title: "Fix timezone drift in delivery windows", status: "in_review", priority: 1, assignee: "bram", dept: "platform", labels: ["bug"], due: null, comments: 8, sub: [2, 2], pr: "#471" },
  { id: "PLT-198", title: "Drop the legacy v1 tracking endpoint", status: "done", priority: 3, assignee: "kavya", dept: "platform", labels: ["cleanup"], due: null, comments: 5, sub: [3, 3] },
  { id: "SUP-88", title: "Draft refund policy macros for damaged parcels", status: "executing", priority: 2, assignee: "pia", dept: "support", labels: ["macros"], due: "Dec 17", comments: 2, sub: null },
  { id: "SUP-91", title: "Weekly triage digest is missing weekend tickets", status: "backlog", priority: 2, assignee: "oskar", dept: "support", labels: ["bug"], due: null, comments: 0, sub: null },
  { id: "SUP-79", title: "Customer asks: can we export invoices as CSV?", status: "in_review", priority: 3, assignee: "lena", dept: "support", labels: ["question"], due: null, comments: 4, sub: null },
  { id: "RSH-31", title: "Benchmark route-optimiser against last quarter's lanes", status: "executing", priority: 2, assignee: "elio", dept: "research", labels: ["analysis"], due: "Dec 22", comments: 1, sub: [1, 3] },
  { id: "RSH-34", title: "Survey: how do dispatchers handle failed deliveries?", status: "backlog", priority: 3, assignee: "wen", dept: "research", labels: ["interviews"], due: null, comments: 0, sub: null },
  { id: "SUP-74", title: "Escalation template for lost-in-transit claims", status: "done", priority: 3, assignee: "pia", dept: "support", labels: ["macros"], due: null, comments: 3, sub: null },
];
export const statusLabels = { backlog: "Backlog", executing: "Executing", blocked: "Blocked", in_review: "In review", done: "Done" };
export const statusOrder = ["backlog", "executing", "blocked", "in_review", "done"];
export const priorityLabels = ["Urgent", "High", "Medium", "Low"];

// Todo detail (PLT-214)
export const todoDetail = {
  id: "PLT-214",
  title: "Nightly export times out on large tenants",
  status: "executing",
  priority: 1,
  assignee: "kavya",
  creator: "tomas",
  dept: "platform",
  labels: ["bug", "export"],
  due: "Dec 16",
  created: "Dec 9",
  sprint: "Sprint 24",
  summary: "The 02:00 export job for tenants with more than 40,000 shipments is killed at the 15-minute limit. Three tenants have missed their morning report this week.",
  sections: [
    { h: "Observed", p: "The job loads every shipment for the tenant into memory, sorts, then writes one CSV. On the largest tenant (61,400 shipments) it reaches the limit at roughly 88% and the partial file is discarded." },
    { h: "Expected", p: "The export streams in pages of 2,000 rows, writes as it goes, and finishes in under 6 minutes for the largest tenant. A failed page is retried twice before the job reports a partial result." },
  ],
  acceptance: [
    { t: "Largest sample tenant exports in under 6 minutes", done: true },
    { t: "Memory stays under 400 MB during the export", done: true },
    { t: "A failing page is retried, then reported as a partial result", done: true },
    { t: "Regression test covers a 50,000-row fixture", done: false },
    { t: "Release note drafted", done: false },
  ],
  subtasks: [
    { id: "PLT-214.1", title: "Reproduce with a 60k-row fixture", status: "done", assignee: "bram" },
    { id: "PLT-214.2", title: "Stream rows in keyset-paginated pages", status: "done", assignee: "kavya" },
    { id: "PLT-214.3", title: "Retry and partial-result reporting", status: "done", assignee: "kavya" },
    { id: "PLT-214.4", title: "Regression test with 50k-row fixture", status: "executing", assignee: "kavya" },
    { id: "PLT-214.5", title: "Review pass", status: "backlog", assignee: "noor" },
  ],
  links: [
    { kind: "pr", label: "Stream nightly export in pages", ref: "#486", state: "draft" },
    { kind: "session", label: "Kavya · export streaming", ref: "session 4f2a", state: "running" },
    { kind: "todo", label: "Blocks PLT-231 · Morning report email", ref: "PLT-231", state: "backlog" },
  ],
  timeline: [
    { who: "tomas", kind: "comment", when: "Dec 9, 14:02", text: "Three tenants missed the morning report. Kavya, can you take this? Start by reproducing it." },
    { who: "kavya", kind: "status", when: "Dec 9, 14:05", text: "moved to Executing" },
    { who: "bram", kind: "comment", when: "Dec 10, 09:40", text: "Fixture is in. 61,400 rows, 38 MB of CSV. Fails at the 15-minute limit on every run." },
    { who: "kavya", kind: "comment", when: "Dec 11, 16:20", text: "Keyset pagination on (created_at, id) works. Peak memory dropped from 1.9 GB to 210 MB. Retry logic next." },
    { who: "kavya", kind: "comment", when: "Dec 12, 11:48", text: "Retry and partial results are in. Opened a draft PR. Writing the regression test now." },
    { who: "sam", kind: "comment", when: "Dec 12, 17:30", text: "Thanks. Please keep the CSV column order identical, some customers parse it by position." },
  ],
};

// ---------- Chat ----------
export const chatSessions = [
  { id: "s1", title: "Nightly export streaming", who: "kavya", when: "now", running: true, unread: 0, group: "Today" },
  { id: "s2", title: "Triage digest missing weekends", who: "oskar", when: "12m", running: true, unread: 2, group: "Today" },
  { id: "s3", title: "Printer template migration plan", who: "tomas", when: "1h", running: false, unread: 0, group: "Today", blocked: true },
  { id: "s4", title: "Refund macros: wording review", who: "pia", when: "3h", running: false, unread: 0, group: "Today" },
  { id: "s5", title: "Route optimiser benchmark setup", who: "elio", when: "Yesterday", running: false, unread: 0, group: "Yesterday" },
  { id: "s6", title: "Timezone drift root cause", who: "bram", when: "Yesterday", running: false, unread: 0, group: "Yesterday" },
  { id: "s7", title: "Weekly status for Iris", who: "iris", when: "Dec 11", running: false, unread: 0, group: "Earlier" },
  { id: "s8", title: "Audit log pagination options", who: "kavya", when: "Dec 10", running: false, unread: 0, group: "Earlier" },
];
export const chat = {
  session: { id: "s1", title: "Nightly export streaming", employee: "kavya", engine: "claude", model: "Sonnet", todo: "PLT-214", branch: "fix/export-streaming", context: 62, cost: "$0.84", turn: "running" },
  messages: [
    { role: "user", who: "sam", time: "11:42", text: "Kavya, how is the export fix going? Tomas says the largest tenant still times out in staging." },
    { role: "assistant", who: "kavya", time: "11:42", blocks: [
      { type: "thinking", duration: "9s", text: "Staging uses the old config for PAGE_SIZE, so it may still be loading everything. I should check the config loader before assuming the code fix is wrong. Then run the 60k fixture against the streaming path and compare memory." },
      { type: "text", text: "Good catch to ask. I suspect staging is not using the new page size at all. Let me check the config loader and run the large fixture." },
      { type: "tool", name: "Read", target: "src/export/config.ts", status: "done", ms: 41, output: "export const PAGE_SIZE = Number(process.env.EXPORT_PAGE_SIZE ?? 0) // 0 = load everything" },
      { type: "tool", name: "Bash", target: "pnpm vitest run export/stream --reporter=dot", status: "done", ms: 18400, output: "✓ streams 61,400 rows in 2,000-row pages (5.2s)\n✓ retries a failed page twice, then reports partial\n✗ keeps column order stable when a page is retried\n\nTests  2 passed, 1 failed", failed: true },
      { type: "text", text: "Two findings:\n\n1. **Staging default.** `EXPORT_PAGE_SIZE` falls back to `0`, which means \"load everything\", so staging never takes the streaming path.\n2. **Retry bug.** When a page is retried, rows from the failed attempt are written again, which shifts the column order for later pages." },
      { type: "tool", name: "Edit", target: "src/export/config.ts", status: "done", ms: 12, diff: { add: 2, del: 1 } },
      { type: "tool", name: "Edit", target: "src/export/stream.ts", status: "running", ms: null, diff: { add: 14, del: 6 } },
    ]},
  ],
  queued: "Also bump the default to 2,000 and note it in the release notes",
  composerHint: "Message Kavya, or type / for commands",
};

// ---------- Cron (dense utility) ----------
export const cron = [
  { id: "c1", name: "Nightly export", schedule: "0 2 * * *", human: "Every day 02:00", owner: "kavya", next: "in 14h 18m", last: "Dec 13, 02:00", lastResult: "failed", dur: "15m 00s", runs: [1,1,1,0,1,1,0], enabled: true },
  { id: "c2", name: "Weekly triage digest", schedule: "0 8 * * 1", human: "Mondays 08:00", owner: "oskar", next: "in 1d 20h", last: "Dec 8, 08:00", lastResult: "ok", dur: "2m 11s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c3", name: "Carrier rate refresh", schedule: "*/30 * * * *", human: "Every 30 minutes", owner: "bram", next: "in 12m", last: "Dec 13, 11:30", lastResult: "ok", dur: "41s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c4", name: "Stale Todo sweep", schedule: "0 * * * *", human: "Hourly", owner: "tomas", next: "in 33m", last: "Dec 13, 11:00", lastResult: "ok", dur: "18s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c5", name: "Morning brief for Sam", schedule: "30 7 * * 1-5", human: "Weekdays 07:30", owner: "iris", next: "in 1d 20h", last: "Dec 12, 07:30", lastResult: "ok", dur: "1m 52s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c6", name: "Refund macro audit", schedule: "0 9 * * 5", human: "Fridays 09:00", owner: "pia", next: "in 6d", last: "Dec 12, 09:00", lastResult: "ok", dur: "4m 06s", runs: [1,1,0,1,1,1,1], enabled: true },
  { id: "c7", name: "Benchmark lane snapshot", schedule: "0 4 * * 0", human: "Sundays 04:00", owner: "elio", next: "in 2d", last: "Dec 7, 04:00", lastResult: "ok", dur: "9m 40s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c8", name: "Dependency advisory scan", schedule: "15 6 * * *", human: "Every day 06:15", owner: "kavya", next: "in 18h", last: "Dec 13, 06:15", lastResult: "ok", dur: "58s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c9", name: "Disk usage report", schedule: "0 0 1 * *", human: "1st of the month", owner: "tomas", next: "in 18d", last: "Dec 1, 00:00", lastResult: "ok", dur: "12s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c10", name: "Customer survey reminder", schedule: "0 10 * * 3", human: "Wednesdays 10:00", owner: "wen", next: "paused", last: "Nov 26, 10:00", lastResult: "skipped", dur: "-", runs: [1,1,0,0,0,0,0], enabled: false },
  { id: "c11", name: "Log rotation check", schedule: "45 23 * * *", human: "Every day 23:45", owner: "bram", next: "in 12h", last: "Dec 12, 23:45", lastResult: "ok", dur: "6s", runs: [1,1,1,1,1,1,1], enabled: true },
  { id: "c12", name: "Escalation inbox check", schedule: "*/10 8-18 * * 1-5", human: "Every 10 min, work hours", owner: "pia", next: "in 4m", last: "Dec 13, 11:50", lastResult: "retry", dur: "1m 20s", runs: [1,1,1,0,1,1,1], enabled: true },
];
export const limits = [
  { id: "l1", name: "Claude · primary", kind: "engine", used: 71, window: "5-hour window", resets: "resets in 2h 05m", weekly: 48, note: "Opus 5.5 heavy this week" },
  { id: "l2", name: "Claude · overflow", kind: "engine", used: 22, window: "5-hour window", resets: "resets in 3h 40m", weekly: 15, note: "" },
  { id: "l3", name: "Codex", kind: "engine", used: 9, window: "Daily", resets: "resets at 00:00", weekly: 31, note: "" },
  { id: "l4", name: "Speech-to-text", kind: "service", used: 38, window: "Monthly", resets: "resets Jan 1", weekly: null, note: "7.6 of 20 h" },
];

// ---------- Org ----------
export const orgEdges = people.filter(p => p.reportsTo).map(p => [p.reportsTo, p.id]);

// ---------- Settings ----------
export const settings = {
  sections: [
    { id: "general", label: "General", fields: [
      { type: "text", label: "Instance name", value: "Brightline Freight", hint: "Shown in the window title and notifications." },
      { type: "select", label: "Default engine", value: "Claude", options: ["Claude", "Codex"], hint: "Used for new chats that do not name an engine." },
      { type: "select", label: "Default model", value: "Sonnet", options: ["Opus", "Sonnet", "Haiku"] },
      { type: "toggle", label: "Auto-compact long sessions", value: true, hint: "Compacts a session at a natural boundary when context passes 80%." },
    ]},
    { id: "notifications", label: "Notifications", fields: [
      { type: "toggle", label: "Notify when a Todo needs me", value: true },
      { type: "toggle", label: "Notify on failed cron runs", value: true },
      { type: "toggle", label: "Daily digest by email", value: false },
      { type: "select", label: "Quiet hours", value: "22:00 to 07:00", options: ["Off", "22:00 to 07:00", "Custom"] },
    ]},
    { id: "appearance", label: "Appearance", fields: [
      { type: "segmented", label: "Theme", value: "System", options: ["Light", "Dark", "System"] },
      { type: "segmented", label: "Density", value: "Comfortable", options: ["Compact", "Comfortable", "Spacious"] },
      { type: "toggle", label: "Reduce motion", value: false },
    ]},
    { id: "access", label: "Access", fields: [
      { type: "text", label: "Gateway address", value: "http://gateway.local:7777", mono: true },
      { type: "secret", label: "API token", value: "••••••••••••••••a91f", hint: "Created Nov 2. Rotate if shared." },
      { type: "toggle", label: "Require sign-in on the LAN", value: true },
    ]},
    { id: "connectors", label: "Connectors", fields: [] },
    { id: "danger", label: "Data", fields: [] },
  ],
  connectors: [
    { name: "Telegram", state: "Connected", detail: "@brightline_ops_bot" },
    { name: "GitHub", state: "Connected", detail: "brightline/parcel-api" },
    { name: "Email (SMTP)", state: "Not configured", detail: "" },
  ],
  activeSection: "general",
};
