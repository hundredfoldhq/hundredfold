/**
 * What a board member's own employees may spend (spec 013, personal-department.md, "Who pays, and what stops it").
 *
 * `member_employee_allowance`: one row for each member an owner has ever allowed. A member with no row is not allowed. A row
 * is turned off with `turned_off_at` and keeps its limit, so that turning somebody off never takes a limit away.
 * `limit_usd` has no default: an owner writes the figure, and 0 is one. `cost_cleared_at` is when an owner last saved the row: a
 * turn of unknown cost that ran before it no longer holds the member's next turns, and counts at zero.
 *
 * `member_unknown_turns`: a turn the engine itself said it could not cost (it reported no cost and no tokens, the ledger having
 * no column for that), written as the turn ends. A refused turn, or one that failed before a model ran, says no such thing.
 *
 * `member_allowance_notices`: what the owners were told about a member in a month, so that each is said once.
 */
export const MEMBER_ALLOWANCE_DDL = `
CREATE TABLE IF NOT EXISTS member_employee_allowance (
  person         TEXT PRIMARY KEY,
  limit_usd      REAL NOT NULL CHECK (limit_usd >= 0),
  engines        TEXT NOT NULL CHECK (json_valid(engines)),
  models         TEXT NOT NULL CHECK (json_valid(models)),
  account        TEXT,
  allowed_by     TEXT NOT NULL,
  allowed_at     TEXT NOT NULL,
  cost_cleared_at TEXT,
  turned_off_by  TEXT,
  turned_off_at  TEXT
);
CREATE TABLE IF NOT EXISTS member_unknown_turns (
  person  TEXT NOT NULL,
  at_ms   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_unknown_turns ON member_unknown_turns (person, at_ms);
CREATE TABLE IF NOT EXISTS member_allowance_notices (
  person   TEXT NOT NULL,
  kind     TEXT NOT NULL,
  month    TEXT NOT NULL,
  told_at  TEXT NOT NULL,
  PRIMARY KEY (person, kind, month)
);
`;
