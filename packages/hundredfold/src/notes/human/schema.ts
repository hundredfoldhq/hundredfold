/**
 * The tables of human notes (specs/025-notes-canvas/data-model.md). All new ones: no existing table changes, so an older
 * gateway opens the database and leaves them alone. None references a table it writes to, for the same reason.
 *
 * A person is a slot, `@operator` or `user:<id>`, as in private boards. Where the record of who is behind something cannot
 * name one, it says `unrecorded`, and `nobody` for the gateway's own words. Times are ISO text.
 */

/**
 * One row for each note, kept after deletion. A purged row still says who could read it, for the chats that did. `num` is what
 * the search index goes by, in a column of its own because VACUUM may renumber a bare rowid. It never leaves the gateway:
 * outside it, a note is its `id`.
 */
const HUMAN_NOTES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_notes (
  num             INTEGER PRIMARY KEY,
  id              TEXT NOT NULL UNIQUE CHECK (length(id) = 16),
  owner           TEXT,
  title           TEXT NOT NULL,
  folder          TEXT NOT NULL,
  open_to_company INTEGER NOT NULL CHECK (open_to_company IN (0, 1)),
  locked          INTEGER NOT NULL CHECK (locked IN (0, 1)),
  made_from       TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  deleted_at      TEXT,
  purged_at       TEXT,
  words_behind    INTEGER NOT NULL DEFAULT 0 CHECK (words_behind IN (0, 1)),
  doc_number      INTEGER NOT NULL DEFAULT 0,
  has_canvas      INTEGER NOT NULL DEFAULT 0 CHECK (has_canvas IN (0, 1))
)`;

const HUMAN_NOTE_PEOPLE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_people (
  note_id TEXT NOT NULL,
  person  TEXT NOT NULL,
  role    TEXT NOT NULL CHECK (role IN ('read', 'edit')),
  since   TEXT NOT NULL,
  PRIMARY KEY (note_id, person)
)`;

const HUMAN_NOTE_DEPARTMENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_departments (
  note_id    TEXT NOT NULL,
  department TEXT NOT NULL,
  PRIMARY KEY (note_id, department)
)`;

const HUMAN_NOTE_STOPS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_stops (
  note_id  TEXT NOT NULL,
  employee TEXT NOT NULL,
  "by"     TEXT NOT NULL,
  at       TEXT NOT NULL,
  PRIMARY KEY (note_id, employee)
)`;

/** A page of a custom app, other than its first, that somebody pressed Start for in a note (FR-048). */
const HUMAN_NOTE_APP_STARTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_app_starts (
  note_id TEXT NOT NULL,
  person  TEXT NOT NULL,
  app     TEXT NOT NULL,
  path    TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (note_id, person, app, path)
)`;

/** The Yjs document, with no deleted text in it. */
const HUMAN_NOTE_DOCS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_docs (
  note_id TEXT PRIMARY KEY,
  state   BLOB NOT NULL
)`;

/** Changes not yet folded into the document's state. They can hold deleted text, so they are never sent to anybody. */
const HUMAN_NOTE_UPDATES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_updates (
  note_id TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  data    BLOB NOT NULL,
  PRIMARY KEY (note_id, seq)
)`;

/** What an agent was given, so that its save can be compared with it. */
const HUMAN_NOTE_READS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_reads (
  note_id  TEXT NOT NULL,
  revision TEXT NOT NULL,
  blocks   TEXT NOT NULL CHECK (json_valid(blocks)),
  at       TEXT NOT NULL,
  PRIMARY KEY (note_id, revision)
)`;

const HUMAN_NOTE_FILES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_files (
  note_id TEXT NOT NULL,
  sha256  TEXT NOT NULL,
  name    TEXT NOT NULL,
  type    TEXT NOT NULL,
  size    INTEGER NOT NULL,
  PRIMARY KEY (note_id, sha256)
)`;

/** Every file the note has been stored with, and whether it is in it now. */
const HUMAN_NOTE_SOURCES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_sources (
  note_id TEXT NOT NULL,
  sha256  TEXT NOT NULL,
  present INTEGER NOT NULL CHECK (present IN (0, 1)),
  PRIMARY KEY (note_id, sha256)
)`;

/** Who has uploaded a file the note has not been stored with since, and when. */
const HUMAN_NOTE_UPLOADS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_uploads (
  note_id TEXT NOT NULL,
  sha256  TEXT NOT NULL,
  person  TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (note_id, sha256, person)
)`;

/** The copies of notes that are being made, so that one the gateway stopped part way through is cleared when it starts. */
const HUMAN_NOTE_COPIES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_copies (
  note_id TEXT PRIMARY KEY
)`;

/**
 * What changed a note. A `repair` is the gateway mending a broken block tree by itself, `by` `nobody`, and a `late` change
 * is words that arrived late put where they belong: later undos need their records, they are never shown in the history
 * and cannot be undone. `shown` is 0 for those, and for anything else the history does not list.
 */
const HUMAN_NOTE_CHANGES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_changes (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL,
  "by"       TEXT NOT NULL,
  session_id TEXT,
  started_at TEXT NOT NULL,
  ended_at   TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('edit', 'undo', 'restore', 'made', 'repair', 'late')),
  blocks     TEXT NOT NULL CHECK (json_valid(blocks)),
  shown      INTEGER NOT NULL CHECK (shown IN (0, 1)),
  undone_by  TEXT,
  version_id TEXT,
  undoes     TEXT,
  effect     INTEGER NOT NULL DEFAULT 0
)`;

/**
 * The records of the changes, in the order `num`: one for a change that is over, and one for each update of a change
 * still open, or left so by a stop. `record` and `trace` are packed (`record-codec.ts`); `size` is the record's unpacked.
 * `since` is set on the record of a whole change: where the first of the rows it replaced stood. A `record` that is one
 * zero byte stands where none could be made.
 */
const HUMAN_NOTE_RECORDS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_records (
  num       INTEGER PRIMARY KEY,
  note_id   TEXT NOT NULL,
  change_id TEXT NOT NULL,
  size      INTEGER NOT NULL,
  trace     BLOB NOT NULL,
  record    BLOB NOT NULL,
  since     INTEGER
)`;

/**
 * Late words that could not be put anywhere, for whoever typed them, until they dismiss them. Where nothing says who
 * typed them they are whoever sent the update's, and `typist_known` is 0.
 */
const HUMAN_NOTE_UNPLACED_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_unplaced (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL,
  person     TEXT NOT NULL,
  session_id TEXT,
  block      TEXT,
  text       TEXT NOT NULL,
  typist_known INTEGER NOT NULL,
  units      TEXT NOT NULL DEFAULT '[]',
  at         TEXT NOT NULL
)`;

/**
 * What was stored of a note that could not be opened when a version was restored over it, kept so that a wrong restore
 * can be put right by hand. Nothing reads it.
 */
const HUMAN_NOTE_REPLACED_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_replaced (
  note_id TEXT NOT NULL,
  at      TEXT NOT NULL,
  part    INTEGER NOT NULL,
  data    BLOB NOT NULL,
  PRIMARY KEY (note_id, at, part)
)`;

/**
 * `state` is compressed. It is one update, or with `parts`, their lengths, several: the stored bytes as they were, which
 * may still hold what had been removed by then. Those are only ever read into a document, never given as they are.
 * `files` are the hashes of the files it holds, which whoever may see the version may have.
 */
const HUMAN_NOTE_VERSIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS human_note_versions (
  id      TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  at      TEXT NOT NULL,
  state   BLOB NOT NULL,
  parts   TEXT CHECK (parts IS NULL OR json_valid(parts)),
  files   TEXT CHECK (files IS NULL OR json_valid(files))
)`;

/**
 * Who wrote a text that can start or steer an agent. Rows are only added, so `id` orders them: the newest row of a `kind`
 * and `ref` carries the fingerprint the text had then. `until` is set only when somebody takes the text on.
 */
const TEXT_AUTHORS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS text_authors (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('todo', 'comment', 'project', 'series', 'cron', 'board_hook', 'calendar_hook')),
  ref         TEXT NOT NULL,
  person      TEXT NOT NULL,
  at          TEXT NOT NULL,
  until       TEXT,
  fingerprint TEXT NOT NULL
)`;

/** Everybody behind a chat, for notes. Only added to; `at` moves forward each time somebody is added again. */
const SESSION_NOTE_PEOPLE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_note_people (
  session_id TEXT NOT NULL,
  person     TEXT NOT NULL,
  at         TEXT NOT NULL,
  PRIMARY KEY (session_id, person)
)`;

/** What a chat is a copy of, written in the copy's own transaction: nothing else says so afterwards. */
const SESSION_NOTE_COPIES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_note_copies (
  session_id TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL
)`;

/** The chat that started a chat recorded under another one, written in the same transaction as the chat. */
const SESSION_NOTE_STARTERS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_note_starters (
  session_id TEXT PRIMARY KEY,
  starter_id TEXT NOT NULL
)`;

/** The notes a chat received something of. Only added to. */
const SESSION_NOTE_MARKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_note_marks (
  session_id TEXT NOT NULL,
  note_id    TEXT NOT NULL,
  first_at   TEXT NOT NULL,
  last_at    TEXT NOT NULL,
  PRIMARY KEY (session_id, note_id)
)`;

/** A row's `rowid` is its note's `num`. Queried only for the notes a reader may already read. */
const HUMAN_NOTES_FTS_TABLE_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS human_notes_fts USING fts5(title, body, tokenize='unicode61')`;

const table = (name: string, tableDdl: string, ...indexes: string[]) =>
  ({ name, tableDdl, ddl: [tableDdl, ...indexes].map((statement) => `${statement};`).join("\n") });

/** In the form the boot migration makes and verifies tables (work-items/migrate.ts). */
export const NOTES_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  table("human_notes", HUMAN_NOTES_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_notes_owner ON human_notes(owner)",
    "CREATE INDEX IF NOT EXISTS idx_human_notes_open ON human_notes(owner) WHERE open_to_company = 1 AND deleted_at IS NULL AND purged_at IS NULL"),
  table("human_note_people", HUMAN_NOTE_PEOPLE_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_people_person ON human_note_people(person)"),
  table("human_note_departments", HUMAN_NOTE_DEPARTMENTS_TABLE_DDL),
  table("human_note_stops", HUMAN_NOTE_STOPS_TABLE_DDL),
  table("human_note_app_starts", HUMAN_NOTE_APP_STARTS_TABLE_DDL),
  table("human_note_docs", HUMAN_NOTE_DOCS_TABLE_DDL),
  table("human_note_updates", HUMAN_NOTE_UPDATES_TABLE_DDL),
  table("human_note_reads", HUMAN_NOTE_READS_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_reads_at ON human_note_reads(note_id, at)"),
  table("human_note_copies", HUMAN_NOTE_COPIES_TABLE_DDL),
  table("human_note_files", HUMAN_NOTE_FILES_TABLE_DDL),
  table("human_note_sources", HUMAN_NOTE_SOURCES_TABLE_DDL),
  table("human_note_uploads", HUMAN_NOTE_UPLOADS_TABLE_DDL),
  table("human_note_changes", HUMAN_NOTE_CHANGES_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_changes_note ON human_note_changes(note_id, started_at)"),
  table("human_note_versions", HUMAN_NOTE_VERSIONS_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_versions_note ON human_note_versions(note_id, at)"),
  table("human_note_records", HUMAN_NOTE_RECORDS_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_records_note ON human_note_records(note_id, num)",
    "CREATE INDEX IF NOT EXISTS idx_human_note_records_change ON human_note_records(change_id)"),
  table("human_note_unplaced", HUMAN_NOTE_UNPLACED_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_human_note_unplaced_note ON human_note_unplaced(note_id, person)"),
  table("human_note_replaced", HUMAN_NOTE_REPLACED_TABLE_DDL),
  table("text_authors", TEXT_AUTHORS_TABLE_DDL,
    "CREATE INDEX IF NOT EXISTS idx_text_authors_ref ON text_authors(kind, ref)"),
  table("session_note_people", SESSION_NOTE_PEOPLE_TABLE_DDL),
  table("session_note_copies", SESSION_NOTE_COPIES_TABLE_DDL),
  table("session_note_starters", SESSION_NOTE_STARTERS_TABLE_DDL),
  table("session_note_marks", SESSION_NOTE_MARKS_TABLE_DDL),
  table("human_notes_fts", HUMAN_NOTES_FTS_TABLE_DDL),
];
