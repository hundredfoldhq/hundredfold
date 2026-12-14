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
    proposal: { changes: 3, summary: "Wed 18 is a day off: 1 block to Thu, 1 to Mon, 1 to Fri · 1 added, 1 removed" } },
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


// ---------- Calendar states the first mock-ups do not draw (spec 013) ----------
// Invented content only. Used by the cal-* , board-private and m-cal-* screens.
export const calendarStates = {
  // Deadline warning on a block (FR-032, FR-033) and a day over capacity (FR-035).
  risk: {
    todo: "ME-24", title: "Write the Q1 hiring plan", board: "Personal", block: "Mon 16 · 10:00–12:00 · chunk 1 of 2",
    state: "Will miss", deadline: "Tue 17, 16:00", deadlineKind: "Soft deadline",
    left: "4h", leftMin: 240, free: "2h", freeMin: 120, short: "2h",
    unplaced: "The second chunk (2h) has no room before the deadline.",
    took: [
      { what: "Meetings and busy blocks", amount: "4h 15m" },
      { what: "Pinned: ME-22, Mon 09:30", amount: "30m" },
      { what: "Ahead of it: ME-12, due Thu", amount: "3h" },
    ],
    fixes: [
      { id: "deadline", icon: "calendar", label: "Move deadline to Thu 19", effect: "Fits it all", best: true },
      { id: "priority", icon: "up", label: "Raise priority to High", effect: "Recovers 1h 30m, 30m short" },
      { id: "hard", icon: "shield", label: "Make the deadline hard", effect: "Adds evenings, fits it" },
      { id: "estimate", icon: "edit", label: "Shorten estimate to 2h", effect: "Matches what fits" },
      { id: "free", icon: "x", label: "Free “Lunch” on Mon 16", effect: "Gives 1h, 1h short" },
    ],
    // Monday, packed: the day the scheduler cannot fit everything into.
    monday: [
      { kind: "repeat", title: "Gym", start: "07:00", end: "08:00", repeat: "skippable", outside: true },
      { kind: "work", todo: "ME-35", title: "Reconcile the card statements", start: "08:00", end: "09:00", priority: 2 },
      { kind: "busy", title: "Standup", start: "09:00", end: "09:15", source: "Google", repeat: "daily" },
      { kind: "fixed", todo: "ME-22", title: "Call the accountant", start: "09:30", end: "10:00", pinned: true },
      { kind: "work", todo: "ME-24", title: "Write the Q1 hiring plan", start: "10:00", end: "12:00", chunk: "1 of 2", state: "miss" },
      { kind: "work", todo: "ME-38", title: "Reply to the landlord", start: "12:00", end: "12:30" },
      { kind: "busy", title: "Lunch", start: "12:30", end: "13:30", source: "Busy block", repeat: "weekdays" },
      { kind: "work", todo: "ME-39", title: "Update the packing list", start: "13:30", end: "14:00", priority: 3 },
      { kind: "work", todo: "ME-12", title: "Quarterly VAT return", start: "14:00", end: "15:00", chunk: "3 of 3" },
      { kind: "busy", title: "School run", start: "15:00", end: "15:30", source: "Busy block", repeat: "weekdays" },
      { kind: "work", todo: "ME-40", title: "Draft the offsite agenda", start: "15:30", end: "17:30", chunk: "1 of 1" },
      { kind: "work", todo: "ME-41", title: "Tidy the shared drive", start: "17:30", end: "19:00", priority: 3 },
    ],
    over: { day: "Mon 16", by: "1h 15m", planned: "9h", free: "9h 15m", why: "ME-37 “Send the offsite agenda” is due Mon 17:00 and has no room.", moves: "ME-41 and ME-39 (1h 45m, Low) to Thu 19" },
    atRisk: [
      { todo: "ME-24", title: "Write the Q1 hiring plan", state: "miss", why: "Short by 2h before Tue 17, 16:00" },
      { todo: "ME-37", title: "Send the offsite agenda", state: "miss", why: "Not placed: Mon 16 is over capacity" },
    ],
  },

  // A run applied its changes; the user reviews or undoes (FR-034, FR-039, FR-057; plan call C17).
  moved: {
    n: 3, sub: "1 added · 1 removed", ran: "11:02",
    groups: [
      { kind: "moved", label: "Moved", items: [
        { todo: "ME-31", title: "Prepare board update slides", from: "Wed 18 · 09:30", to: "Thu 19 · 09:30", why: "Wed 18 is a day off." },
        { todo: "ME-24", title: "Write the Q1 hiring plan", chunk: "2 of 2", from: "Wed 18 · 14:00", to: "Mon 16 · 15:30", why: "Wed 18 is a day off. Monday keeps the Tue 17 deadline." },
        { todo: "ME-17", title: "Read the carrier contract draft", from: "Wed 18 · 10:00", to: "Fri 13 · 14:00", why: "Wed 18 is a day off. First free slot after now." },
      ]},
      { kind: "added", label: "Added", items: [
        { todo: "ME-26", title: "Renew domain names", to: "Tue 17 · 09:30", why: "New Todo, placed with a suggested 15m estimate." },
      ]},
      { kind: "removed", label: "Removed", items: [
        { todo: "ME-29", title: "Book the dentist follow-up", from: "Wed 18 · 16:00", why: "You marked it done at 10:58." },
      ]},
    ],
    run: { trigger: "Day off set on Wed 18", at: "11:02 – 11:03", who: "Claude · Sonnet", cost: "$0.04",
      against: "Did not move ME-12 off Thu 19. Its deadline is hard and no later slot exists." },
  },

  // Settings → Calendar with Google: sync failing, and the reconnect steps (FR-009, FR-060 to FR-069).
  google: {
    account: "sam@brightline.example", lastSync: "08:41", lastSyncAgo: "3 h ago",
    error: { title: "Sync stopped: Google no longer accepts the saved access",
      why: "Access was removed or expired. Nothing is lost; changes since 08:41 sync after you reconnect." },
    steps: [
      { n: 1, title: "Open Google", body: "Allow access. The page Google ends on will not load, as expected." },
      { n: 2, title: "Paste the address from the browser bar", body: "Copy the whole address of that page and paste it here.", value: "http://127.0.0.1:8765/oauth/google?code=4%2F0Aea9x…&state=h7f2" },
    ],
    calendars: [
      { id: "main", name: "Brightline", note: "Your main calendar · 41 events this month", read: true, ignore: false },
      { id: "oncall", name: "Team on-call", note: "Read-only · 30 events", read: true, ignore: true },
      { id: "holidays", name: "UK holidays", note: "Subscribed · 9 events", read: false, ignore: false },
    ],
    hideTitles: { on: false, example: "Busy (Hundredfold)" },
    rules: [
      { id: "r1", when: "Calendar is", value: "Brightline › Focus", then: "Becomes a Todo on Personal" },
      { id: "r2", when: "Title contains", value: "#todo", then: "Becomes a Todo on Personal" },
    ],
  },

  // The repeating-series editor (FR-040 to FR-048). The dialog is the shared one.
  series: {
    todo: "ME-9", title: "Weekly review", board: "Personal",
    days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], on: [0, 0, 0, 0, 1, 0, 0], every: 1, unit: "week",
    fixed: true, time: "11:30", length: "1h",
    kinds: [
      { id: "must", label: "Must-do", line: "A missed one stays open and stacks up (×2) until you do it." },
      { id: "skip", label: "Skippable", line: "A missed one is skipped when the next one is due." },
    ],
    kind: "must", stack: 5, paused: false, end: "Mar 28",
    open: "2 open now: Dec 6 (overdue) and Dec 13",
    note: "Changes apply to occurrences not yet created.",
  },

  // Busy block editor, per-event buffers and the single-day override menu (FR-025, FR-029a).
  dayoff: {
    menu: { title: "Fri 13 · this day only", current: "Stop early", currentAt: "18:00",
      items: [
        { id: "later", label: "Start later today", icon: "clock", more: true },
        { id: "early", label: "Stop early", icon: "moveTo", more: true, on: "18:00" },
        { id: "block", label: "Block 13:00–15:00", icon: "x" },
        { id: "off", label: "No tasks today", icon: "moon" },
        { id: "reset", label: "Reset to normal hours", icon: "back", sep: true },
      ],
      foot: "Resets tomorrow. Runs the scheduler when you choose." },
    busy: { title: "Dentist", day: "Tue 17", start: "14:30", end: "15:30", repeat: "Does not repeat",
      before: "20m", after: "10m", defBefore: "0m", defAfter: "10m",
      hint: "Work is kept out of the buffers. The default is 0m before meetings and 10m after." },
    edit: "Tue 17, 14:30–15:30",
  },

  // A private board of the user's own (FR-073, FR-075, FR-076).
  privateBoard: {
    name: "Kitchen renovation", prefix: "KIT", members: ["sam", "tomas"], open: 5, blocked: 1,
    sprint: null,
    todos: [
      { id: "KIT-6", title: "Get a third quote for the extractor hood", status: "backlog", priority: 2, assignee: null, dept: "platform", labels: ["quotes"], due: null, comments: 0, sub: null },
      { id: "KIT-7", title: "Order the tap and sink", status: "backlog", priority: 3, assignee: null, dept: "platform", labels: ["order"], due: null, comments: 1, sub: null },
      { id: "KIT-5", title: "Confirm the water shut-off window", status: "blocked", priority: 1, assignee: null, dept: "platform", labels: ["schedule"], due: "Dec 20", comments: 2, sub: null, blockedOn: "Tomas: ask the landlord" },
      { id: "KIT-2", title: "Agree the electrician's start date", status: "executing", priority: 1, assignee: null, dept: "platform", labels: ["schedule"], due: "Dec 18", comments: 3, sub: [1, 3] },
      { id: "KIT-4", title: "Choose worktop and splashback", status: "executing", priority: 2, assignee: null, dept: "platform", labels: ["design"], due: null, comments: 5, sub: null },
      { id: "KIT-1", title: "Measure the room and check the plan", status: "in_review", priority: 2, assignee: null, dept: "platform", labels: ["measure"], due: null, comments: 2, sub: [2, 2] },
    ],
    people: { "KIT-2": "tomas", "KIT-5": "tomas", "KIT-4": "sam", "KIT-1": "sam", "KIT-6": "sam", "KIT-7": "sam" },
    boards: {
      personal: { name: "Personal", prefix: "ME", note: "Only you" },
      all: [{ name: "Everything", note: "Boards you can read" }],
      shared: [{ name: "Platform", prefix: "PLT" }, { name: "Support", prefix: "SUP" }, { name: "Research", prefix: "RSH" }],
      mine: [{ name: "Kitchen renovation", prefix: "KIT", note: "Private · you and 1 member", current: true }],
    },
    confirm: {
      title: "Make Kitchen renovation visible to everyone?",
      body: "Its 6 Todos and their comments will show to everyone who can read boards. Agents working on it will no longer be told it is private.",
      keep: "Keep private", go: "Make not private",
    },
  },

  // Phone: the block action sheet (FR-008, FR-036).
  phone: {
    sheet: { todo: "ME-12", title: "Quarterly VAT return", when: "Fri 15:30–16:30 · chunk 2 of 3", left: "2h left",
      actions: [
        { id: "done", icon: "check", label: "Mark done", hint: "Counts the full 1h" },
        { id: "part", icon: "clock", label: "Mark 30m done", hint: "The other 30m stays scheduled" },
        { id: "replan", icon: "refresh", label: "Re-plan from now", hint: "Unfinished blocks before now are placed again" },
      ],
      move: { day: "Fri 13", start: "15:30", step: "5 min steps" } },
  },
};
