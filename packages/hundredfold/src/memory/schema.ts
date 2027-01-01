/** The memory tables (specs/017-memory-stores/data-model.md). With memory off they exist and stay empty. */

export const MEMORY_STORES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_stores (
  id         TEXT PRIMARY KEY,
  namespace  TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  indexed_on TEXT
)`;

export const MEMORY_ENTRIES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_entries (
  id              TEXT PRIMARY KEY,
  store           TEXT NOT NULL,
  text            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('fact', 'log')),
  writer_kind     TEXT NOT NULL,
  writer          TEXT,
  session_id      TEXT,
  todo_id         TEXT,
  deposited       INTEGER NOT NULL CHECK (deposited IN (0, 1)),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  version         INTEGER NOT NULL,
  strength_base   REAL NOT NULL CHECK (strength_base BETWEEN 0 AND 1),
  strength_at     TEXT NOT NULL,
  recall_count    INTEGER NOT NULL,
  last_recalled_at TEXT,
  pinned_at       TEXT,
  pinned_by       TEXT,
  archived_at     TEXT,
  archived_reason TEXT,
  moved_from      TEXT,
  index_ref       TEXT,
  index_state     TEXT NOT NULL CHECK (index_state IN ('pending', 'indexed', 'none')),
  CHECK ((pinned_at IS NULL) = (pinned_by IS NULL)),
  CHECK (pinned_at IS NULL OR archived_at IS NULL)
)`;

const MEMORY_ENTRIES_INDEX_DDL = `
CREATE INDEX IF NOT EXISTS idx_memory_entries_store ON memory_entries(store, archived_at, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_entries_newest ON memory_entries(archived_at, created_at, id, store);
CREATE INDEX IF NOT EXISTS idx_memory_entries_ref ON memory_entries(index_ref);
CREATE INDEX IF NOT EXISTS idx_memory_entries_session ON memory_entries(session_id);
CREATE INDEX IF NOT EXISTS idx_memory_entries_todo ON memory_entries(todo_id);
CREATE INDEX IF NOT EXISTS idx_memory_entries_pinned ON memory_entries(store, pinned_at);
CREATE INDEX IF NOT EXISTS idx_memory_entries_pending ON memory_entries(store) WHERE index_state = 'pending';`;

export const MEMORY_INDEX_JOBS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_index_jobs (
  id         INTEGER PRIMARY KEY,
  entry_id   TEXT,
  op         TEXT NOT NULL CHECK (op IN ('put', 'delete')),
  ref        TEXT,
  namespace  TEXT,
  attempts   INTEGER NOT NULL,
  next_at    TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL
)`;

const MEMORY_INDEX_JOBS_INDEX_DDL = `
CREATE INDEX IF NOT EXISTS idx_memory_index_jobs_entry ON memory_index_jobs(entry_id, id);
CREATE INDEX IF NOT EXISTS idx_memory_index_jobs_ref ON memory_index_jobs(ref);`;

export const MEMORY_ACTIVITY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_activity (
  id         INTEGER PRIMARY KEY,
  ref        TEXT NOT NULL UNIQUE,
  at         TEXT NOT NULL,
  action     TEXT NOT NULL,
  entry_id   TEXT,
  store      TEXT,
  target     TEXT,
  actor_kind TEXT,
  actor      TEXT,
  session_id TEXT,
  todo_id    TEXT,
  rule       TEXT,
  detail     TEXT
)`;

const MEMORY_ACTIVITY_INDEX_DDL = `
CREATE INDEX IF NOT EXISTS idx_memory_activity_entry ON memory_activity(entry_id, id);
CREATE INDEX IF NOT EXISTS idx_memory_activity_store ON memory_activity(store, id);`;

export const SESSION_MEMORY_SCOPE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_memory_scope (
  session_id TEXT PRIMARY KEY,
  todo_id    TEXT,
  todo_board TEXT,
  todo_counts INTEGER NOT NULL CHECK (todo_counts IN (0, 1)),
  pinned_at  TEXT NOT NULL,
  told       TEXT
)`;

/**
 * A proposed move, a flag or a duplicate pair, and what became of it. `text_hash` is the entry's text when it was raised:
 * a rejected one is not raised again while the text is the same.
 */
export const MEMORY_SUGGESTIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_suggestions (
  id         TEXT PRIMARY KEY,
  entry_id   TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('move', 'personal', 'duplicate')),
  target     TEXT,
  source     TEXT NOT NULL CHECK (source IN ('import', 'api', 'check')),
  note       TEXT,
  state      TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'changed', 'rejected', 'stale')),
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  text_hash  TEXT NOT NULL
)`;

const MEMORY_SUGGESTIONS_INDEX_DDL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_suggestions_open ON memory_suggestions(entry_id, kind, coalesce(target, '')) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_memory_suggestions_entry ON memory_suggestions(entry_id);
CREATE INDEX IF NOT EXISTS idx_memory_suggestions_target ON memory_suggestions(target);
CREATE INDEX IF NOT EXISTS idx_memory_suggestions_newest ON memory_suggestions(state, created_at, id);`;

/**
 * What the background checks have still to look at, so that an idle pass reads no entry. Triggers keep it: a new entry,
 * and every new version of one, is due again. An entry of a private store stays due for the personal check, which reads
 * it once the store is shared. A deposit that could not be compared waits until `duplicate_at`, longer each time.
 */
export const MEMORY_CHECKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS memory_checks (
  entry_id        TEXT PRIMARY KEY,
  store           TEXT NOT NULL,
  personal_due    INTEGER NOT NULL CHECK (personal_due IN (0, 1)),
  duplicate_due   INTEGER NOT NULL CHECK (duplicate_due IN (0, 1)),
  duplicate_waits INTEGER NOT NULL DEFAULT 0,
  duplicate_at    INTEGER NOT NULL DEFAULT 0
)`;

/** Not `INSERT OR REPLACE`: in a trigger, the conflict clause of the statement that fired it wins. */
const dueTrigger = (name: string, when: string): string => `
CREATE TRIGGER IF NOT EXISTS ${name} ${when} ON memory_entries BEGIN
  DELETE FROM memory_checks WHERE entry_id = new.id;
  INSERT INTO memory_checks (entry_id, store, personal_due, duplicate_due)
    VALUES (new.id, new.store, new.archived_at IS NULL, new.archived_at IS NULL AND new.deposited = 1);
END;`;

/** The last statement queues what was saved before this table was made. */
const MEMORY_CHECKS_EXTRAS_DDL = `
CREATE INDEX IF NOT EXISTS idx_memory_checks_personal ON memory_checks(store) WHERE personal_due = 1;
CREATE INDEX IF NOT EXISTS idx_memory_checks_duplicate ON memory_checks(duplicate_at) WHERE duplicate_due = 1;
${dueTrigger("memory_checks_new", "AFTER INSERT")}
${dueTrigger("memory_checks_changed", "AFTER UPDATE OF version")}
CREATE TRIGGER IF NOT EXISTS memory_checks_gone AFTER DELETE ON memory_entries BEGIN
  DELETE FROM memory_checks WHERE entry_id = old.id;
END;
INSERT INTO memory_checks (entry_id, store, personal_due, duplicate_due)
  SELECT id, store, archived_at IS NULL, archived_at IS NULL AND deposited = 1 FROM memory_entries
   WHERE NOT EXISTS (SELECT 1 FROM memory_checks);`;

/** The deposits once found to repeat this entry, to be compared again. `entry` is how the statement names its id. */
export const recheckDuplicatesSql = (entry: string): string => `UPDATE memory_checks SET duplicate_due = 1, duplicate_waits = 0, duplicate_at = 0 WHERE entry_id IN
    (SELECT s.entry_id FROM memory_suggestions AS s JOIN memory_entries AS e ON e.id = s.entry_id
      WHERE s.target = ${entry} AND s.kind = 'duplicate' AND e.archived_at IS NULL)`;

/**
 * What is open about this entry, or names it as a duplicate, goes stale. The unary plus keeps this on the two entry
 * indexes: by state it would read every open suggestion for each entry that moves.
 */
export const staleSuggestionsSql = (entry: string): string => `UPDATE memory_suggestions SET state = 'stale'
   WHERE +state = 'open' AND (entry_id = ${entry} OR (kind = 'duplicate' AND target = ${entry}))`;

/**
 * What no longer stands once its entry changes. An edit, a move, an archive or a restore gives the entry a new version,
 * and deleting for good leaves nothing about it, no note that may quote it included. These are triggers so that they hold
 * for whatever writes the entry, an older version that knows nothing of suggestions among them.
 */
const MEMORY_SUGGESTIONS_TRIGGERS_DDL = `
CREATE TRIGGER IF NOT EXISTS memory_suggestions_stale AFTER UPDATE OF version ON memory_entries BEGIN
  ${recheckDuplicatesSql("new.id")};
  ${staleSuggestionsSql("new.id")};
END;
CREATE TRIGGER IF NOT EXISTS memory_suggestions_gone AFTER DELETE ON memory_entries BEGIN
  DELETE FROM memory_suggestions WHERE entry_id = old.id OR (kind = 'duplicate' AND target = old.id);
END;`;

/** In creation order. Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const MEMORY_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "memory_stores", tableDdl: MEMORY_STORES_TABLE_DDL, ddl: `${MEMORY_STORES_TABLE_DDL};` },
  { name: "memory_entries", tableDdl: MEMORY_ENTRIES_TABLE_DDL, ddl: `${MEMORY_ENTRIES_TABLE_DDL};${MEMORY_ENTRIES_INDEX_DDL}` },
  { name: "memory_index_jobs", tableDdl: MEMORY_INDEX_JOBS_TABLE_DDL, ddl: `${MEMORY_INDEX_JOBS_TABLE_DDL};${MEMORY_INDEX_JOBS_INDEX_DDL}` },
  { name: "memory_activity", tableDdl: MEMORY_ACTIVITY_TABLE_DDL, ddl: `${MEMORY_ACTIVITY_TABLE_DDL};${MEMORY_ACTIVITY_INDEX_DDL}` },
  { name: "session_memory_scope", tableDdl: SESSION_MEMORY_SCOPE_TABLE_DDL, ddl: `${SESSION_MEMORY_SCOPE_TABLE_DDL};` },
  { name: "memory_suggestions", tableDdl: MEMORY_SUGGESTIONS_TABLE_DDL, ddl: `${MEMORY_SUGGESTIONS_TABLE_DDL};${MEMORY_SUGGESTIONS_INDEX_DDL}` },
  { name: "memory_checks", tableDdl: MEMORY_CHECKS_TABLE_DDL, ddl: `${MEMORY_CHECKS_TABLE_DDL};${MEMORY_CHECKS_EXTRAS_DDL}${MEMORY_SUGGESTIONS_TRIGGERS_DDL}` },
];

/** Word search over entry text: FTS5 with external content, kept current by triggers (the `work_items_fts` pattern). */
export const MEMORY_FTS_STATEMENTS = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(text, content='memory_entries', content_rowid='rowid', tokenize='unicode61')`,
  `CREATE TRIGGER IF NOT EXISTS memory_entries_fts_ai AFTER INSERT ON memory_entries BEGIN
  INSERT INTO memory_entries_fts(rowid, text) VALUES (new.rowid, new.text);
END`,
  `CREATE TRIGGER IF NOT EXISTS memory_entries_fts_ad AFTER DELETE ON memory_entries BEGIN
  INSERT INTO memory_entries_fts(memory_entries_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END`,
  // Only a change of text reindexes: a recall strengthens rows without touching their words.
  `CREATE TRIGGER IF NOT EXISTS memory_entries_fts_au AFTER UPDATE OF text ON memory_entries BEGIN
  INSERT INTO memory_entries_fts(memory_entries_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO memory_entries_fts(rowid, text) VALUES (new.rowid, new.text);
END`,
];
