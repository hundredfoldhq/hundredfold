/**
 * The record of a session choosing to stop hearing about one of its children.
 *
 * Additive and standalone, never a column on `sessions`: the exact-shape
 * verifier refuses drift in an existing table. A row is kept when the parent
 * re-attaches (`reattached_at` is set) so the audit trail survives; it is
 * deleted only with either session. Active means `reattached_at IS NULL`.
 * A leaf module, so the Todo schema can apply it without importing the
 * session registry.
 */
export const SESSION_DETACHMENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_detachments (
  parent_session_id TEXT NOT NULL,
  child_session_id  TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  created_by        TEXT NOT NULL,
  reattached_at     TEXT,
  reattached_by     TEXT,
  suppressed        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (parent_session_id, child_session_id)
)`;

export const SESSION_DETACHMENTS_DDL = `
${SESSION_DETACHMENTS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_session_detachments_active
  ON session_detachments(parent_session_id) WHERE reattached_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_session_detachments_child
  ON session_detachments(child_session_id);
`;
