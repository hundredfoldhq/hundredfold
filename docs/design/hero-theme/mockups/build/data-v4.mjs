// v4 SAMPLE DATA: everything in data-v3 plus the features the operator asked for in v4.
// The Hero · Advanced mock-ups render exactly this. Invented content only.
// "Today" is Fri Dec 13, the time is 11:50. The operator is Sam (data.me).
export * from "./data-v3.mjs";

// ---------- Navigation (v4) ----------
// Consoles get their own rail item and sidebar, like chats (no longer a "Terminals" section in
// the chat list). Calendar is new. screen = mocked screen id or null.
export const railV4 = [
  { id: "chat", label: "Chat", screen: "chat" },
  { id: "consoles", label: "Consoles", screen: "console" },
  { id: "todos", label: "Todos", screen: "board" },
  { id: "calendar", label: "Calendar", screen: "calendar" },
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
// Phone tab bar: Calendar takes the slot Notes has today. "More" opens a sheet that lists Notes,
// Consoles, Org, Cron, Limits, Auto-Dispatch, Hooks, Activity, Skills and Settings.
export const mobileTabsV4 = [
  { id: "chat", label: "Chat", screen: "m-chat" },
  { id: "todos", label: "Todos", screen: "m-board" },
  { id: "calendar", label: "Calendar", screen: "m-calendar" },
  { id: "more", label: "More", screen: null },
];

// ---------- Session ↔ Todo links (shown on the chat, not only on the Todo) ----------
// role main = the Todo the session was started under; mentioned = it was @-mentioned on these.
export const sessionTodos = {
  s1: [
    { id: "PLT-214", role: "main", title: "Nightly export times out on large tenants", status: "executing" },
    { id: "PLT-219", role: "mentioned", title: "Add idempotency keys to the shipment webhook", status: "executing", via: "Bram mentioned Kavya · Dec 12" },
    { id: "SUP-79", role: "mentioned", title: "Customer asks: can we export invoices as CSV?", status: "in_review", via: "Lena mentioned Kavya · Dec 13" },
  ],
  s9: [{ id: "PLT-214.1", role: "main", title: "Reproduce with a 60k-row fixture", status: "done" }],
};

// ---------- Context: what the session is working with (lifted OUT of the composer) ----------
// Today the composer carries the model chip, fallback, context ring and status line, and is
// cluttered. v4 shows this outside it. Safe and Plus decide where (see CONTRACT v4).
export const contextV4 = {
  session: "s1",
  model: { engine: "Claude", model: "Sonnet", effort: "High", fallback: "Haiku", profile: "Default" },
  window: { usedPct: 62, used: "124k", size: "200k", autoCompact: "at 80%", breakdown: [
    { label: "System + tools", tokens: "18k" }, { label: "Files", tokens: "41k" },
    { label: "Conversation", tokens: "57k" }, { label: "Teammates' results", tokens: "8k" },
  ]},
  workspace: { branch: "fix/export-streaming", base: "main", ahead: 3, dirty: 2, cwd: "~/brightline/api" },
  files: [
    { path: "src/export/stream.ts", state: "editing", add: 14, del: 6 },
    { path: "src/export/config.ts", state: "edited", add: 2, del: 1 },
    { path: "src/export/stream.test.ts", state: "read" },
    { path: "fixtures/README.md", state: "read" },
  ],
  teammates: [{ who: "bram", title: "Regression fixture for PLT-214", state: "Working", session: "s9" }],
  skills: ["export-runbook", "release-notes"],
  tools: { mcp: "Hundredfold · 24 tools", allowed: "Bash, Edit, Read, Grep" },
  attachments: [{ name: "staging-timeout.log", size: "84 KB", kind: "text" }],
  spend: { turn: "$0.31", session: "$0.84", todo: "$3.12" },
  turn: { state: "Running", elapsed: "1m 12s", status: "1 teammate working" },
};

// ---------- Send-later messages (one-time scheduling in chat) ----------
export const scheduledMessages = [
  { id: "smsg_1", session: "s1", at: "Today 18:00", atLong: "Fri Dec 13, 18:00", status: "pending",
    text: "If the 60k run is green, open the PR and ask Noor for the review pass." },
  { id: "smsg_2", session: "s1", at: "Mon 09:00", atLong: "Mon Dec 16, 09:00", status: "pending",
    text: "Morning: check last night's export logs for the three large tenants and report back." },
];
export const schedulePresets = ["In 1 hour", "This evening 18:00", "Tomorrow 09:00", "Monday 09:00", "Custom…"];

// ---------- Delayed dispatch (one-time start for a Todo) ----------
// Shown as a clock chip on the board card, and as "Dispatches Mon 09:00" with Change / Cancel.
export const scheduledDispatch = {
  "PLT-221": { at: "Mon 09:00", atLong: "Mon Dec 16, 09:00", by: "Sam" },
  "RSH-34": { at: "Tue 14:00", atLong: "Tue Dec 17, 14:00", by: "Iris" },
};

// ---------- Attachments open in an in-app tab (never a browser tab) ----------
export const viewer = {
  file: { name: "memory-profile.png", size: "212 KB", kind: "image", dims: "1600 × 900",
    from: "PLT-214 · attached by Bram · Dec 10", todo: "PLT-214" },
  // what the image shows (draw it in SVG): peak memory before vs after the keyset fix
  chart: { title: "Export worker memory (MB)", before: [180, 420, 760, 1120, 1480, 1790, 1900], after: [150, 190, 205, 210, 208, 206, 210], xLabel: "minutes", yMax: 2000 },
  actions: ["Zoom", "Download", "Share", "Open in Todo"],
  siblings: [
    { name: "staging-timeout.log", size: "84 KB", kind: "text" },
    { name: "memory-profile.png", size: "212 KB", kind: "image", active: true },
  ],
};

// ---------- Todo detail, v4.1 (operator, supersedes activityFilters below) ----------
// ONE top-level tab row, no second filter row. Comments is its own tab (todoDetail.timeline, kind
// comment). Activity is the history feed (todoHistory) with runs as plain lines in it
// (todoExtra.runs), e.g. "Kavya worked on this · Completed", never "Run 2".
export const todoTabsV41 = [
  { id: "overview", label: "Overview" },
  { id: "comments", label: "Comments", count: 5 },
  { id: "activity", label: "Activity", count: 9 },
  { id: "subtasks", label: "Sub-tasks", count: "3/5" },
  { id: "sessions", label: "Sessions", count: 3 },
  { id: "files", label: "Files", count: 2 },
];
export const runLines = [
  { who: "kavya", when: "Dec 11, 16:20", text: "Kavya worked on this · Completed", handoff: true },
  { who: "kavya", when: "Dec 13, 11:42", text: "Kavya is working on this · Running" },
];

// ---------- (superseded by todoTabsV41) Todo detail: Jira-style activity filter ----------
// Shown as tabs: All | Comments | History | Runs | Sessions. Counts are for the PLT-214 tabs.
export const activityFilters = [
  { id: "all", label: "All", count: 17 },
  { id: "comments", label: "Comments", count: 5 },
  { id: "history", label: "History", count: 7 },
  { id: "runs", label: "Runs", count: 2 },
  { id: "sessions", label: "Sessions", count: 3 },
];
// History entries (field changes), newest last. Comments are data.todoDetail.timeline (kind comment);
// runs are data-v3 todoExtra.runs; sessions are todoExtra.sessions.
export const todoHistory = [
  { who: "tomas", when: "Dec 9, 14:00", field: "Created", to: "To do" },
  { who: "tomas", when: "Dec 9, 14:01", field: "Priority", from: "Medium", to: "High" },
  { who: "kavya", when: "Dec 9, 14:05", field: "Status", from: "To do", to: "In progress" },
  { who: "tomas", when: "Dec 9, 14:06", field: "Sprint", from: "None", to: "Sprint 24" },
  { who: "kavya", when: "Dec 10, 10:12", field: "Label", to: "export" },
  { who: "sam", when: "Dec 12, 17:31", field: "Deadline", from: "Dec 18", to: "Mon Dec 16" },
  { who: "sam", when: "Dec 12, 17:32", field: "Estimate", from: "—", to: "6h" },
];
// Scheduling fields on a Todo (from the calendar spec). Shown in the Todo's properties.
export const todoSchedule = {
  "PLT-214": { estimate: "6h", progress: "4h 10m", remaining: "1h 50m", minChunk: "30m", auto: false, deadline: "Mon Dec 16", hard: false, fixed: null },
  "ME-12": { estimate: "3h", progress: "1h", remaining: "2h", minChunk: "30m", auto: true, deadline: "Thu Dec 19", hard: true, fixed: null, schedule: "Work hours" },
};

// ---------- Consoles: their own sidebar, like chats ----------
// status: running | idle | exited (code) | failed. who = the employee whose session owns it, or null (yours).
export const consoles = {
  sections: [
    { title: "Yours", rows: [
      { id: "k1", title: "export tests", cmd: "pnpm vitest --watch src/export", cwd: "~/brightline/api", status: "running", active: true },
      { id: "k3", title: "gateway logs", cmd: "tail -f logs/gateway.log", cwd: "~/brightline/ops", status: "running" },
      { id: "k4", title: "psql staging (read-only)", cmd: "psql $STAGING_RO_URL", cwd: "~/brightline/api", status: "idle" },
    ]},
    { title: "Employees", rows: [
      { id: "k2", title: "Fixture build", cmd: "pnpm fixtures:anonymise --rows 61400", cwd: "~/brightline/api", status: "running", who: "bram", session: "s9" },
      { id: "k6", title: "Benchmark lanes Q3", cmd: "python bench/lanes.py --quarter q3", cwd: "~/brightline/research", status: "running", who: "elio" },
    ]},
    { title: "Recent", rows: [
      { id: "k5", title: "Migration dry run", cmd: "pnpm db:migrate --dry-run", cwd: "~/brightline/api", status: "exited", code: 1, when: "10:31" },
      { id: "k7", title: "Release build", cmd: "pnpm build", cwd: "~/brightline/web", status: "exited", code: 0, when: "Yesterday" },
    ]},
  ],
  // The open console tabs in the console work area (same tab system as chat panes).
  tabs: [
    { id: "k1", title: "export tests", status: "running", active: true },
    { id: "k2", title: "Fixture build", status: "running", who: "bram" },
    { id: "k5", title: "Migration dry run", status: "exited", code: 1 },
  ],
  output: {
    k1: [
      { t: "cmd", s: "$ pnpm vitest --watch src/export" },
      { t: "dim", s: " RUN  v3.2.4  ~/brightline/api" },
      { t: "ok", s: " ✓ src/export/stream.test.ts > streams 61,400 rows in 2,000-row pages  5214ms" },
      { t: "ok", s: " ✓ src/export/stream.test.ts > retries a failed page twice, then reports partial  311ms" },
      { t: "err", s: " ✗ src/export/stream.test.ts > keeps column order stable when a page is retried" },
      { t: "err", s: "   AssertionError: expected [ 'id', 'tenant', 'weight', … ] to deeply equal [ 'id', 'tenant', 'created_at', … ]" },
      { t: "dim", s: "     at src/export/stream.test.ts:88:31" },
      { t: "plain", s: "" },
      { t: "plain", s: " Test Files  1 failed (1)" },
      { t: "plain", s: "      Tests  1 failed | 2 passed (3)" },
      { t: "dim", s: "   Duration  6.41s" },
      { t: "plain", s: "" },
      { t: "dim", s: " Waiting for file changes…  press h to show help, q to quit" },
    ],
    k2: [
      { t: "cmd", s: "$ pnpm fixtures:anonymise --rows 61400" },
      { t: "plain", s: " reading staging dump … 61,400 shipments" },
      { t: "plain", s: " anonymising names, addresses, phone numbers" },
      { t: "plain", s: " ████████████████████░░░░  83%  51,200 / 61,400 rows" },
    ],
  },
  // Who can type: your own consoles are interactive; an employee's is read-only unless you take it over.
  inputHint: "Type a command · ⌃C to interrupt",
  readOnlyHint: "Bram's console · read-only · Take over",
};

// ---------- Calendar (the Motion replacement; spec specs/013-todo-calendar) ----------
// View: 7 days from today, Fri Dec 13 → Thu Dec 19, working hours 08:00–19:00. Times are local.
export const calendar = {
  today: "Fri Dec 13", now: "11:50",
  views: ["Day", "Week", "7 days", "Month"], view: "7 days",
  range: "Dec 13 – 19",
  hours: [8, 19],
  scheduler: { lastRun: "11:02", nextRun: "~12:00", state: "Up to date", runs: "Hourly, and on changes",
    proposal: { changes: 3, summary: "Day off on Wed: 2 blocks moved to Thu, 1 to Fri" } },
  sync: { provider: "Google Calendar", account: "sam@brightline.example", state: "Synced 2 min ago" },
  days: [
    { key: "fri13", label: "Fri 13", today: true,
      deadlines: [],
      items: [
        { kind: "repeat", title: "Gym", start: "07:00", end: "08:00", repeat: "skippable", note: "Mon, Wed, Fri · skippable", done: true, outside: true },
        { kind: "busy", title: "Standup", start: "09:00", end: "09:15", source: "Google", repeat: "daily" },
        { kind: "work", todo: "ME-12", title: "Quarterly VAT return", start: "09:30", end: "10:30", chunk: "1 of 3", done: true },
        { kind: "work", todo: "PLT-228", title: "Review: rate-limit headers", start: "10:45", end: "11:15", done: true },
        { kind: "repeat", todo: "ME-9", title: "Weekly review", start: "11:30", end: "12:30", repeat: "must-do", stack: 2, note: "×2 · 1 overdue from Dec 6" },
        { kind: "busy", title: "Carrier sync with Northline", start: "13:00", end: "14:00", source: "Google" },
        { kind: "work", todo: "ME-17", title: "Read the carrier contract draft", start: "14:00", end: "14:45", estimate: "~45m", suggested: true },
        { kind: "busy", title: "School run", start: "15:00", end: "15:30", source: "Busy block", repeat: "weekdays" },
        { kind: "work", todo: "ME-12", title: "Quarterly VAT return", start: "15:30", end: "16:30", chunk: "2 of 3", progress: "1h of 3h" },
        { kind: "fixed", todo: "ME-15", title: "Book flights for January offsite", start: "17:00", end: "17:30", pinned: true },
      ]},
    { key: "sat14", label: "Sat 14", weekend: true, deadlines: [], items: [] },
    { key: "sun15", label: "Sun 15", weekend: true, deadlines: [], items: [] },
    { key: "mon16", label: "Mon 16",
      deadlines: [{ todo: "PLT-214", title: "Nightly export times out on large tenants", time: null, hard: false }],
      items: [
        { kind: "repeat", title: "Gym", start: "07:00", end: "08:00", repeat: "skippable", outside: true },
        { kind: "busy", title: "Standup", start: "09:00", end: "09:15", source: "Google", repeat: "daily" },
        { kind: "dispatch", todo: "PLT-221", title: "Dispatch: Retry budget for carrier lookups", start: "09:00", end: "09:00", note: "Kavya starts" },
        { kind: "fixed", todo: "ME-22", title: "Call the accountant", start: "09:30", end: "10:00", pinned: true },
        { kind: "work", todo: "ME-24", title: "Write the Q1 hiring plan", start: "10:00", end: "12:00", chunk: "1 of 2" },
        { kind: "busy", title: "Lunch", start: "12:30", end: "13:30", source: "Busy block", repeat: "weekdays" },
        { kind: "work", todo: "ME-12", title: "Quarterly VAT return", start: "14:00", end: "15:00", chunk: "3 of 3" },
        { kind: "busy", title: "School run", start: "15:00", end: "15:30", source: "Busy block", repeat: "weekdays" },
        { kind: "work", todo: "ME-24", title: "Write the Q1 hiring plan", start: "15:30", end: "17:30", chunk: "2 of 2" },
      ]},
    { key: "tue17", label: "Tue 17",
      deadlines: [{ todo: "SUP-88", title: "Draft refund policy macros", time: "16:00", hard: true }],
      items: [
        { kind: "busy", title: "Standup", start: "09:00", end: "09:15", source: "Google", repeat: "daily" },
        { kind: "work", todo: "ME-26", title: "Renew domain names", start: "09:30", end: "09:45", estimate: "~15m", suggested: true },
        { kind: "busy", title: "Quarterly planning", start: "10:00", end: "12:00", source: "Google" },
        { kind: "busy", title: "Dentist", start: "15:00", end: "16:00", source: "Busy block" },
        { kind: "deadline-marker", todo: "SUP-88", title: "Deadline 16:00", start: "16:00", end: "16:00" },
      ]},
    { key: "wed18", label: "Wed 18", off: true, offLabel: "Day off · no tasks", deadlines: [], items: [
        { kind: "repeat", title: "Gym", start: "07:00", end: "08:00", repeat: "skippable", outside: true },
      ]},
    { key: "thu19", label: "Thu 19",
      deadlines: [{ todo: "ME-12", title: "Quarterly VAT return", time: null, hard: true }],
      items: [
        { kind: "busy", title: "Standup", start: "09:00", end: "09:15", source: "Google", repeat: "daily" },
        { kind: "work", todo: "ME-31", title: "Prepare board update slides", start: "09:30", end: "11:30", chunk: "1 of 1", noChunks: true },
        { kind: "busy", title: "Lunch", start: "12:30", end: "13:30", source: "Busy block", repeat: "weekdays" },
      ]},
  ],
  // Side lists
  atRisk: [{ todo: "ME-24", title: "Write the Q1 hiring plan", why: "4h left, deadline Tue 17: only 2h fit before it" }],
  unscheduled: [
    { todo: "ME-33", title: "Sort out the home insurance renewal", estimate: null, why: "Needs an estimate" },
    { todo: "PLT-223", title: "Replace hand-rolled pagination in the audit log", estimate: "3h", why: "Not auto-scheduled" },
  ],
  repeating: [
    { todo: "ME-9", title: "Weekly review", rule: "Every Fri · 1h", kind: "must-do", note: "Missed ones stack: 1 overdue" },
    { todo: "ME-20", title: "Gym", rule: "Mon, Wed, Fri · 07:00 · 1h", kind: "skippable", note: "A missed one is skipped" },
  ],
  personalBoard: { name: "Personal", prefix: "ME", note: "Never dispatched · only you and the scheduler can read it" },
  legend: [
    { kind: "work", label: "Auto-scheduled work" }, { kind: "fixed", label: "Fixed time (pinned)" },
    { kind: "busy", label: "Busy · meetings and blocks" }, { kind: "repeat", label: "Repeating" },
    { kind: "deadline", label: "Deadline" }, { kind: "off", label: "Time off" },
  ],
  // The selected block (opens a popover on desktop, a sheet on the phone).
  selected: { todo: "ME-12", title: "Quarterly VAT return", board: "Personal", block: "Fri 15:30 – 16:30 · chunk 2 of 3",
    estimate: "3h", progress: "1h done · 2h left", minChunk: "30m", deadline: "Thu Dec 19 · hard", schedule: "Work hours", auto: true, pinned: false,
    actions: ["Mark block done", "Pin here", "Open Todo"] },
};

