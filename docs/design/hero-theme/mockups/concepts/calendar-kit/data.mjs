// One invented fortnight, shared by both directions so the pictures differ only by design. Today is Tue 6 Oct 2026, 10:40.
// kind: work (a Todo's block) · event (Google) · fixed (a fixed event made here) · off (Unavailable) · block (Block time)
//       preview (an occurrence of a repeat that is not a Todo yet)
const t = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const at = (kind, span, title, rest = {}) => { const [a, b] = span.split("-"); return { kind, start: t(a), end: t(b), title, ...rest }; };
const standup = () => at("event", "9:00-9:15", "Stand-up", { google: true, daily: true });
const lunch = () => at("off", "12:30-13:15", "Lunch", { repeat: true });
const walks = kind => [at(kind, "7:30-8:00", "Morning walk", { board: "personal", repeat: true }), at(kind, "18:30-19:00", "Evening walk", { board: "personal", repeat: true })];

export const NOW = t("10:40");
export const BOARDS = { studio: "Studio", support: "Support", research: "Research", personal: "Personal" };
export const WORKDAY = [t("9:00"), t("18:00")];

export const DAYS = [
  { key: "6", wd: "Tue", long: "Tuesday", n: 6, today: true, deadlines: [{ title: "Offsite trains", board: "personal", time: "17:00", planned: "15:45" }, { title: "Refund queue before the weekend", board: "support", time: "18:00", planned: "14:30" }, { title: "Onboarding draft", board: "studio", time: "18:00", planned: "10:30" }], anytime: [{ title: "Water the plants", board: "personal", real: true }],
    items: [...walks("work").map((w, i) => ({ ...w, done: i === 0, todo: "ME-40" })), standup(),
      at("work", "9:15-10:15", "Draft the release notes", { board: "studio", todo: "STU-31", chunk: "1 of 3", done: true }),
      at("work", "10:30-12:15", "Write the onboarding guide", { board: "studio", todo: "STU-28", chunk: "2 of 4", now: true }),
      lunch(), at("event", "13:30-14:15", "Partner call", { google: true }),
      at("work", "14:30-15:30", "Answer the refund queue", { board: "support", todo: "SUP-12" }),
      at("work", "15:45-16:15", "Book the offsite trains", { board: "personal", todo: "ME-33", pinned: true }),
      at("block", "16:30-18:00", "Blocked", { note: "School play, back online after six" })] },
  { key: "7", wd: "Wed", long: "Wednesday", n: 7, deadlines: [{ title: "Venue reply", board: "studio" }], anytime: [{ title: "Water the plants", board: "personal" }],
    items: [...walks("preview"), standup(), at("work", "9:30-11:30", "Write up the pricing interviews", { board: "research", todo: "RSH-9", chunk: "1 of 2" }),
      at("event", "11:30-12:30", "Design review", { google: true }), lunch(),
      at("work", "13:30-15:30", "Write the onboarding guide", { board: "studio", todo: "STU-28", chunk: "3 of 4" }),
      at("event", "11:45-12:30", "Vendor demo", { google: true }), at("work", "15:45-17:15", "Rewrite the help macros", { board: "support", todo: "SUP-15" }), at("work", "17:15-18:15", "Check the trial accounts", { board: "support", todo: "SUP-20" })] },
  { key: "8", wd: "Thu", long: "Thursday", n: 8, deadlines: [{ title: "Quarterly report", board: "studio", time: "16:00", late: true, planned: "10:45 and 13:30" }], anytime: [{ title: "Water the plants", board: "personal" }],
    items: [...walks("preview"), standup(), at("fixed", "9:30-10:30", "Dentist"),
      at("work", "10:45-12:30", "Prepare the quarterly report", { board: "studio", todo: "STU-22", chunk: "1 of 2", risk: true }), lunch(),
      at("work", "13:30-16:00", "Prepare the quarterly report", { board: "studio", todo: "STU-22", chunk: "2 of 2", risk: true }),
      at("block", "17:15-18:00", "Blocked", { note: "Boiler service" })] },
  { key: "9", wd: "Fri", long: "Friday", n: 9, deadlines: [{ title: "Trip receipts", board: "personal" }], anytime: [{ title: "Water the plants", board: "personal" }],
    items: [...walks("preview"), standup(), at("event", "10:00-12:00", "Quarterly planning", { google: true }), lunch(),
      at("work", "13:30-15:15", "Write up the pricing interviews", { board: "research", todo: "RSH-9", chunk: "2 of 2" }),
      at("work", "15:30-16:15", "Renew the home insurance", { board: "personal", todo: "ME-36", guess: "~45m" }), at("event", "17:00-18:30", "Team social", { google: true })] },
  { key: "10", wd: "Sat", long: "Saturday", n: 10, closed: true, deadlines: [], anytime: [],
    items: [...walks("preview"), at("fixed", "10:00-11:30", "Football practice", { repeat: true }), at("work", "14:00-15:30", "Fix the garden gate", { board: "personal", todo: "ME-29", pinned: true })] },
  { key: "11", wd: "Sun", long: "Sunday", n: 11, closed: true, dayOff: "Day off", deadlines: [], anytime: [], items: [] },
  { key: "12", wd: "Mon", long: "Monday", n: 12, deadlines: [{ title: "Release notes", board: "studio" }], anytime: [],
    items: [...walks("preview"), standup(), at("work", "9:30-12:00", "Plan the autumn release", { board: "studio", todo: "STU-35", chunk: "1 of 2" }), lunch(),
      at("work", "13:30-14:45", "Sort the feature requests", { board: "support", todo: "SUP-23" }), at("event", "15:00-15:30", "One-to-one", { google: true }),
      at("work", "15:45-17:15", "Compare the survey tools", { board: "research", todo: "RSH-14" })] },
  { key: "13", wd: "Tue", long: "Tuesday", n: 13, deadlines: [], anytime: [],
    items: [...walks("preview"), standup(), at("work", "9:30-11:00", "Draft the release notes", { board: "studio", todo: "STU-31", chunk: "2 of 3" }), at("event", "11:00-12:00", "Roadmap review", { google: true }), lunch(),
      at("work", "13:30-16:00", "Plan the autumn release", { board: "studio", todo: "STU-35", chunk: "2 of 2" }), at("work", "16:15-17:15", "Write the onboarding guide", { board: "studio", todo: "STU-28", chunk: "4 of 4" })] },
  { key: "14", wd: "Wed", long: "Wednesday", n: 14, deadlines: [{ title: "Onboarding guide", board: "studio" }], anytime: [],
    items: [...walks("preview"), standup(), at("work", "10:00-12:00", "Compare the survey tools", { board: "research", todo: "RSH-14" }), lunch(), at("event", "14:00-15:00", "Partner call", { google: true }),
      at("work", "15:15-16:15", "Tag last month's tickets", { board: "support", todo: "SUP-18" })] },
  { key: "15", wd: "Thu", long: "Thursday", n: 15, deadlines: [], anytime: [],
    items: [...walks("preview"), standup(), at("work", "9:30-11:30", "Draft the release notes", { board: "studio", todo: "STU-31", chunk: "3 of 3" }), lunch(), at("fixed", "14:30-15:30", "Passport office")] },
  { key: "16", wd: "Fri", long: "Friday", n: 16, deadlines: [{ title: "Autumn release plan", board: "studio" }], anytime: [],
    items: [...walks("preview"), standup(), at("work", "9:30-11:00", "Rewrite the help macros", { board: "support", todo: "SUP-15" }), lunch(), at("event", "16:00-17:00", "Demo hour", { google: true })] },
];
/** Free time left in the working day, in minutes. Negative is how far work runs past its end. */
export function freeMinutes(d) {
  const started = d.items.filter(i => i.start < WORKDAY[1] && i.end > WORKDAY[0] && i.kind !== "preview");
  const past = started.filter(i => i.kind === "work").reduce((n, i) => n + Math.max(0, i.end - WORKDAY[1]), 0);
  if (past) return -past;
  let free = 0;
  for (let m = WORKDAY[0]; m < WORKDAY[1]; m += 5) if (!started.some(i => i.start <= m && i.end > m)) free += 5;
  return free;
}
export const day = key => DAYS.find(d => d.key === key);

export const UNSCHEDULED = [
  { title: "Replace the office router", todo: "STU-40", board: "studio", why: "Needs an estimate" },
  { title: "Read the pension letter", todo: "ME-38", board: "personal", why: "Auto-schedule is off" },
  { title: "Interview two churned customers", todo: "RSH-17", board: "research", why: "Its sprint hasn't started" },
];

// The month: what each day holds beyond the fortnight above, as one-line entries.
const w = (title, board, time) => ({ kind: "work", title, board, time }), e = (title, time) => ({ kind: "event", title, time });
export const MONTH_EXTRA = {
  "28s": [w("Close the September books", "personal", "10:00")], "29s": [w("Ship the billing fix", "studio", "09:30")], "30s": [e("All hands", "15:00"), w("Tag last month's tickets", "support", "10:00")],
  1: [w("Interview guide", "research", "09:30"), e("Partner call", "13:30")], 2: [w("Ship the billing fix", "studio", "09:30"), w("Answer the refund queue", "support", "14:00")], 3: [], 4: [],
  5: [w("Draft the release notes", "studio", "09:30"), w("Rewrite the help macros", "support", "13:30"), e("One-to-one", "15:00")],
  17: [], 18: [], 19: [w("Release week: checks", "studio", "09:30"), e("One-to-one", "15:00")], 20: [w("Release week: checks", "studio", "09:30"), w("Answer the refund queue", "support", "14:00"), e("Roadmap review", "11:00")],
  21: [w("Write the launch post", "studio", "10:00"), e("Design review", "11:30")], 22: [w("Survey analysis", "research", "09:30"), w("Write the launch post", "studio", "13:30")], 23: [e("Demo hour", "16:00"), w("Survey analysis", "research", "09:30")],
  24: [], 25: [], 26: [w("Plan November", "personal", "09:30"), e("One-to-one", "15:00")], 27: [w("Survey analysis", "research", "10:00")], 28: [e("Partner call", "14:00"), w("Help centre audit", "support", "09:30")], 29: [w("Help centre audit", "support", "09:30")], 30: [e("Team offsite", "09:00")],
  31: [], "1n": [],
};
export const MONTH_OFF = new Set(["11", "31"]);
export const MONTH_DUE = { 2: ["Billing fix"], 6: ["Offsite trains", "Refund queue before the weekend", "Onboarding draft"], 7: ["Venue reply"], 8: ["Quarterly report"], 9: ["Trip receipts"], 12: ["Release notes"], 14: ["Onboarding guide"], 16: ["Autumn release plan"], 23: ["Launch post"], 30: ["Survey results"] };
/** Whether something is due on a day of the month, and whether it will be missed. */
export const dueState = key => !MONTH_DUE[key] ? "" : day(key)?.deadlines.some(d => d.late) ? "late" : "due";
