// Sample content for the decision-prompt concepts. Invented, in the existing Hero sample world.
// Decision 1 is the one every screen is about; 2 and 3 only fill the "history" states on chat-resolved.

export const MAIN = {
  id: "d-main",
  asker: "kavya",
  todo: "PLT-214",
  asked: "12:04",
  askedAgo: "4 min ago",
  question: "How should the streaming export roll out?",
  context: "The fix passes on staging. The retry-path regression test is still running.",
  rec: 1,
  other: true,
  options: [
    { label: "Every tenant tonight", detail: "One release. The three affected tenants get their report tomorrow." },
    { label: "Affected tenants first", detail: "Flag on for the three affected tenants, widen after one clean night." },
    { label: "Wait for the regression test", detail: "Holds the fix back about a day, with no rollback risk." },
  ],
  // how it was answered, for the resolved states
  answer: { idx: 1, by: "you", at: "12:08" },
};

export const PAGE = {
  id: "d-page",
  asker: "kavya",
  todo: "PLT-214",
  asked: "11:52",
  question: "Which page size should the export default to?",
  context: "Staging fell back to loading everything because the default was 0.",
  rec: 1,
  other: true,
  options: [
    { label: "1,000 rows", detail: "Lowest memory, slowest export." },
    { label: "2,000 rows", detail: "Matches the six-minute target on the largest tenant." },
    { label: "5,000 rows", detail: "Fastest, but peaks near 400 MB." },
  ],
  answer: { idx: 1, by: "you", at: "11:58" },
};

export const WITHDRAWN = {
  id: "d-wd",
  asker: "kavya",
  todo: "PLT-214",
  asked: "12:01",
  question: "Should a retried page keep the CSV column order?",
  context: "",
  rec: 0,
  other: false,
  options: [
    { label: "Keep it identical", detail: "" },
    { label: "Allow a reorder on retry", detail: "" },
  ],
  withdrawn: { at: "12:02", why: "The answer was already in your comment on the Todo." },
};

export const PROSE = { id: "PLT-226", title: "Migrate label printer templates to the new renderer", who: "tomas", ago: "1 h ago", text: "Sam: confirm printer model list" };
