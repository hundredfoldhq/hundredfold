import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";

// Point the registry DB at a throwaway dir BEFORE importing it (SESSIONS_DB is
// resolved from HUNDREDFOLD_HOME at module load). This keeps the suite off the live DB.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-attach-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Store = typeof import("../store.js");
type Comments = typeof import("../comments.js");
type Attachments = typeof import("../attachments.js");
type Migrate = typeof import("../migrate.js");
let store: Store;
let comments: Comments;
let attachments: Attachments;
let migrate: Migrate;
let db: import("better-sqlite3").Database;

const OPERATOR = { author: "operator", authorKind: "operator", operator: true } as const;
const LEAD = { author: "a-lead", authorKind: "employee", operator: false } as const;
const DEV = { author: "b-dev", authorKind: "employee", operator: false } as const;

beforeAll(async () => {
  store = await import("../store.js");
  comments = await import("../comments.js");
  attachments = await import("../attachments.js");
  migrate = await import("../migrate.js");
  db = (await import("../../shared/db.js")).initDb();
});

function stage(content: Buffer | string): string {
  return attachments.stageAttachmentBuffer(Buffer.isBuffer(content) ? content : Buffer.from(content));
}

function sha(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

describe("addAttachment", () => {
  it("stores an item-level attachment content-addressed with a state-bumping audit event", () => {
    const item = store.createWorkItem({ title: "attach host" });
    const content = Buffer.from("hello attachment");
    const row = attachments.addAttachment({
      workItemId: item.id,
      filename: "notes.txt",
      mime: "text/plain",
      stagedPath: stage(content),
      uploader: OPERATOR,
    });
    expect(row.id).toMatch(/^wia_[0-9a-f]{12}$/);
    expect(row.workItemId).toBe(item.id);
    expect(row.commentId).toBeNull();
    expect(row.filename).toBe("notes.txt");
    expect(row.mime).toBe("text/plain");
    expect(row.bytes).toBe(content.length);
    expect(row.sha256).toBe(sha(content));
    expect(row.uploadedBy).toBe("operator");
    // Content-addressed layout: <attachments>/<sha[0:2]>/<sha>, absolute on the read surface.
    expect(path.isAbsolute(row.storagePath)).toBe(true);
    expect(row.storagePath).toBe(attachments.attachmentPath(row.sha256));
    expect(row.storagePath.endsWith(path.join(row.sha256.slice(0, 2), row.sha256))).toBe(true);
    expect(fs.readFileSync(row.storagePath)).toEqual(content);
    // The DB row keeps the RELATIVE form (spec §3.2: relative to <instance>/attachments/).
    const raw = db.prepare("SELECT storage_path FROM work_item_attachments WHERE id = ?").get(row.id) as { storage_path: string };
    expect(raw.storage_path).toBe(`${row.sha256.slice(0, 2)}/${row.sha256}`);

    const events = store.listWorkItemEvents(item.id);
    expect(events.some((e) => e.kind === "attachment_added" && e.detail?.attachmentId === row.id)).toBe(true);
    expect(store.getWorkItem(item.id)!.version).toBe(item.version + 1);
  });

  it("falls back to application/octet-stream when no mime is given", () => {
    const item = store.createWorkItem({ title: "mime fallback" });
    const row = attachments.addAttachment({
      workItemId: item.id,
      filename: "mystery.bin",
      stagedPath: stage("??"),
      uploader: OPERATOR,
    });
    expect(row.mime).toBe("application/octet-stream");
  });

  it("consumes the staged file (moved into place, not left behind)", () => {
    const item = store.createWorkItem({ title: "staging" });
    const staged = stage("staged once");
    attachments.addAttachment({ workItemId: item.id, filename: "a.txt", stagedPath: staged, uploader: OPERATOR });
    expect(fs.existsSync(staged)).toBe(false);
  });

  it("refuses an unknown Todo and an unknown staged path", () => {
    expect(() =>
      attachments.addAttachment({ workItemId: "ZZZ-999", filename: "x", stagedPath: stage("x"), uploader: OPERATOR }),
    ).toThrow(/not found/);
    const item = store.createWorkItem({ title: "no staged" });
    expect(() =>
      attachments.addAttachment({ workItemId: item.id, filename: "x", stagedPath: path.join(tmp, "nope"), uploader: OPERATOR }),
    ).toThrow(/staged/i);
  });
});

describe("comment attachments", () => {
  it("attaches to the uploader's own comment; the row carries the comment id", () => {
    const item = store.createWorkItem({ title: "comment host" });
    const comment = comments.addComment({ workItemId: item.id, body: "here is a screenshot", author: "a-lead", authorKind: "employee" });
    const row = attachments.addAttachment({
      workItemId: item.id,
      commentId: comment.id,
      filename: "shot.png",
      mime: "image/png",
      stagedPath: stage("png bytes"),
      uploader: LEAD,
    });
    expect(row.commentId).toBe(comment.id);
    const listed = attachments.listAttachments(item.id);
    expect(listed.filter((a) => a.commentId === comment.id).map((a) => a.id)).toEqual([row.id]);
  });

  it("refuses attaching to someone else's comment; the comment author and the operator may", () => {
    const item = store.createWorkItem({ title: "foreign comment" });
    const comment = comments.addComment({ workItemId: item.id, body: "mine", author: "a-lead", authorKind: "employee" });
    expect(() =>
      attachments.addAttachment({ workItemId: item.id, commentId: comment.id, filename: "x", stagedPath: stage("x1"), uploader: DEV }),
    ).toThrow(/comment author/);
    // Operator override stands.
    const byOperator = attachments.addAttachment({
      workItemId: item.id, commentId: comment.id, filename: "op.txt", stagedPath: stage("op"), uploader: OPERATOR,
    });
    expect(byOperator.commentId).toBe(comment.id);
  });

  it("pairs (author, authorKind) — an agent slug colliding with a sentinel cannot claim operator comments", () => {
    const item = store.createWorkItem({ title: "sentinel" });
    const comment = comments.addComment({ workItemId: item.id, body: "operator note", author: "operator", authorKind: "operator" });
    expect(() =>
      attachments.addAttachment({
        workItemId: item.id, commentId: comment.id, filename: "x",
        stagedPath: stage("imp"), uploader: { author: "operator", authorKind: "employee", operator: false },
      }),
    ).toThrow(/comment author/);
  });

  it("refuses a comment from a different Todo and an unknown comment", () => {
    const a = store.createWorkItem({ title: "item a" });
    const b = store.createWorkItem({ title: "item b" });
    const onB = comments.addComment({ workItemId: b.id, body: "b's comment", author: "operator", authorKind: "operator" });
    expect(() =>
      attachments.addAttachment({ workItemId: a.id, commentId: onB.id, filename: "x", stagedPath: stage("x2"), uploader: OPERATOR }),
    ).toThrow(/different Todo/);
    expect(() =>
      attachments.addAttachment({ workItemId: a.id, commentId: "wic_000000000000", filename: "x", stagedPath: stage("x3"), uploader: OPERATOR }),
    ).toThrow(/not found/);
  });

  it("refuses attaching to a tombstoned comment (comment must be live at attach time)", () => {
    const item = store.createWorkItem({ title: "tombstone" });
    const comment = comments.addComment({ workItemId: item.id, body: "soon gone", author: "operator", authorKind: "operator" });
    comments.tombstoneComment(comment.id, { author: "operator", authorKind: "operator", operator: true });
    expect(() =>
      attachments.addAttachment({ workItemId: item.id, commentId: comment.id, filename: "x", stagedPath: stage("x4"), uploader: OPERATOR }),
    ).toThrow(/deleted/);
  });

  it("tombstoning a comment does NOT delete its attachment rows (history semantics)", () => {
    const item = store.createWorkItem({ title: "tombstone keeps rows" });
    const comment = comments.addComment({ workItemId: item.id, body: "with file", author: "operator", authorKind: "operator" });
    const row = attachments.addAttachment({
      workItemId: item.id, commentId: comment.id, filename: "keep.txt", stagedPath: stage("keep"), uploader: OPERATOR,
    });
    comments.tombstoneComment(comment.id, { author: "operator", authorKind: "operator", operator: true });
    expect(attachments.getAttachment(row.id)).toBeDefined();
    expect(fs.existsSync(row.storagePath)).toBe(true);
  });
});

describe("dedup + removal refcounting", () => {
  it("identical content on two items dedupes to ONE file; removing one row keeps it, removing the last unlinks it", () => {
    const a = store.createWorkItem({ title: "dedup a" });
    const b = store.createWorkItem({ title: "dedup b" });
    const content = Buffer.from("shared bytes");
    const first = attachments.addAttachment({ workItemId: a.id, filename: "one.txt", stagedPath: stage(content), uploader: OPERATOR });
    const second = attachments.addAttachment({ workItemId: b.id, filename: "two.txt", stagedPath: stage(content), uploader: OPERATOR });
    expect(first.sha256).toBe(second.sha256);
    expect(first.storagePath).toBe(second.storagePath);
    expect(first.id).not.toBe(second.id);

    expect(attachments.removeAttachment(first.id, OPERATOR)).toBe(true);
    expect(attachments.getAttachment(first.id)).toBeUndefined();
    expect(fs.existsSync(second.storagePath)).toBe(true); // still referenced by the second row

    expect(attachments.removeAttachment(second.id, OPERATOR)).toBe(true);
    expect(fs.existsSync(second.storagePath)).toBe(false); // last reference gone

    const events = store.listWorkItemEvents(a.id);
    expect(events.some((e) => e.kind === "attachment_removed" && e.detail?.attachmentId === first.id)).toBe(true);
    // Removal is audit-only — it does not churn the Todo version.
    const versionEvents = store.listWorkItemEvents(a.id).filter((e) => e.kind === "attachment_removed");
    expect(versionEvents).toHaveLength(1);
  });

  it("a same-content re-upload repairs a corrupted content-addressed blob (review F4)", () => {
    const a = store.createWorkItem({ title: "repair a" });
    const content = Buffer.from("repairable bytes");
    const first = attachments.addAttachment({ workItemId: a.id, filename: "r1.txt", stagedPath: stage(content), uploader: OPERATOR });
    fs.writeFileSync(first.storagePath, "corrupted-on-disk");

    const b = store.createWorkItem({ title: "repair b" });
    const second = attachments.addAttachment({ workItemId: b.id, filename: "r2.txt", stagedPath: stage(content), uploader: OPERATOR });
    expect(second.sha256).toBe(first.sha256);
    // The dedup path verified the existing blob, found it wrong, and atomically
    // replaced it with the known-good staged copy.
    expect(fs.readFileSync(second.storagePath)).toEqual(content);
    expect(fs.readFileSync(first.storagePath)).toEqual(content);
  });

  it("removal is uploader-or-operator", () => {
    const item = store.createWorkItem({ title: "remove authority" });
    const row = attachments.addAttachment({ workItemId: item.id, filename: "mine.txt", stagedPath: stage("lead's"), uploader: LEAD });
    expect(() => attachments.removeAttachment(row.id, DEV)).toThrow(/uploader/);
    expect(attachments.getAttachment(row.id)).toBeDefined();
    expect(attachments.removeAttachment(row.id, OPERATOR)).toBe(true);
  });

  it("removing an unknown attachment returns false", () => {
    expect(attachments.removeAttachment("wia_000000000000", OPERATOR)).toBe(false);
  });
});

describe("caps", () => {
  it("accepts exactly 25 MB, refuses one byte more, and enforces the 200 MB per-item sum (comment rows included)", () => {
    const item = store.createWorkItem({ title: "caps host" });
    const comment = comments.addComment({ workItemId: item.id, body: "cap comment", author: "operator", authorKind: "operator" });
    const big = Buffer.alloc(attachments.ATTACHMENT_MAX_BYTES, 7);

    // 8 × 25 MB = exactly 200 MB. Identical content dedupes on disk but every
    // row's bytes count toward the item budget; two of the rows live on a comment.
    for (let i = 0; i < 8; i++) {
      const row = attachments.addAttachment({
        workItemId: item.id,
        commentId: i < 2 ? comment.id : null,
        filename: `big-${i}.bin`,
        stagedPath: stage(big),
        uploader: OPERATOR,
      });
      expect(row.bytes).toBe(attachments.ATTACHMENT_MAX_BYTES);
    }
    expect(attachments.itemBytesUsed(item.id)).toBe(attachments.ATTACHMENT_ITEM_MAX_BYTES);

    // The sum cap is exact: a single further byte is refused.
    expect(() =>
      attachments.addAttachment({ workItemId: item.id, filename: "straw.txt", stagedPath: stage("!"), uploader: OPERATOR }),
    ).toThrow(/200/);

    // Per-file cap is exact too — and the refusal leaves nothing behind.
    const over = Buffer.alloc(attachments.ATTACHMENT_MAX_BYTES + 1, 7);
    const other = store.createWorkItem({ title: "per-file cap" });
    expect(() =>
      attachments.addAttachment({ workItemId: other.id, filename: "over.bin", stagedPath: stage(over), uploader: OPERATOR }),
    ).toThrow(/25/);
    expect(attachments.listAttachments(other.id)).toHaveLength(0);
    expect(fs.existsSync(attachments.attachmentPath(sha(over)))).toBe(false);
  });
});

describe("listAttachments", () => {
  it("lists item-level and per-comment rows chronologically", () => {
    const item = store.createWorkItem({ title: "list host" });
    const comment = comments.addComment({ workItemId: item.id, body: "c", author: "operator", authorKind: "operator" });
    const one = attachments.addAttachment({ workItemId: item.id, filename: "one.txt", stagedPath: stage("l1"), uploader: OPERATOR });
    const two = attachments.addAttachment({ workItemId: item.id, commentId: comment.id, filename: "two.txt", stagedPath: stage("l2"), uploader: OPERATOR });
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((a) => a.id)).toEqual([one.id, two.id]);
    expect(listed[0].commentId).toBeNull();
    expect(listed[1].commentId).toBe(comment.id);
  });
});

describe("same-filename re-attach supersedes", () => {
  const add = (itemId: string, filename: string, content: string, extra: { commentId?: string; uploader?: typeof OPERATOR | typeof LEAD | typeof DEV } = {}) =>
    attachments.addAttachment({
      workItemId: itemId,
      filename,
      commentId: extra.commentId,
      stagedPath: stage(content),
      uploader: extra.uploader ?? OPERATOR,
    });

  it("lists exactly one current row per filename holding the newest content, and keeps the earlier version reachable", () => {
    const item = store.createWorkItem({ title: "supersede host" });
    const v1 = add(item.id, "notes.md", "first draft");
    const v2 = add(item.id, "notes.md", "second draft, longer");

    const current = attachments.listAttachments(item.id);
    expect(current.map((a) => a.id)).toEqual([v2.id]);
    expect(current[0].sha256).toBe(sha("second draft, longer"));
    expect(current[0].supersededBy).toBeNull();
    expect(current[0].earlierVersions).toEqual([v1.id]);

    const all = attachments.listAttachments(item.id, { includeSuperseded: true });
    expect(all.map((a) => a.id)).toEqual([v1.id, v2.id]);
    expect(all[0].supersededBy).toBe(v2.id);

    // The earlier row and its bytes are untouched.
    const earlier = attachments.getAttachment(v1.id)!;
    expect(fs.readFileSync(earlier.storagePath, "utf8")).toBe("first draft");
    expect(fs.readFileSync(attachments.getAttachment(v2.id)!.storagePath, "utf8")).toBe("second draft, longer");
  });

  it("chains three revisions: only the newest is current and all earlier ones are listed on it", () => {
    const item = store.createWorkItem({ title: "supersede chain" });
    const v1 = add(item.id, "report.md", "r1");
    const v2 = add(item.id, "report.md", "r2");
    const v3 = add(item.id, "report.md", "r3");
    const current = attachments.listAttachments(item.id);
    expect(current.map((a) => a.id)).toEqual([v3.id]);
    expect(current[0].earlierVersions).toEqual([v1.id, v2.id]);
    expect(attachments.listAttachments(item.id, { includeSuperseded: true }).map((a) => a.supersededBy)).toEqual([v3.id, v3.id, null]);
  });

  it("records which attachment a re-attach replaced on the audit event", () => {
    const item = store.createWorkItem({ title: "supersede audit" });
    const v1 = add(item.id, "a.md", "one");
    const v2 = add(item.id, "a.md", "two");
    const events = db
      .prepare("SELECT detail FROM work_item_events WHERE work_item_id = ? AND kind = 'attachment_added' ORDER BY rowid")
      .all(item.id) as Array<{ detail: string }>;
    expect(JSON.parse(events[0].detail).supersedes).toBeUndefined();
    expect(JSON.parse(events[1].detail)).toMatchObject({ attachmentId: v2.id, supersedes: v1.id });
  });

  it("reports the row it replaced on the upload result, and nothing on a first, different-name or comment-scoped attach", () => {
    const item = store.createWorkItem({ title: "supersede result" });
    const comment = comments.addComment({ workItemId: item.id, body: "c", author: "operator", authorKind: "operator" });
    const first = add(item.id, "image.png", "one");
    const second = add(item.id, "image.png", "two");
    expect(first.supersedes).toBeUndefined();
    expect(second.supersedes).toBe(first.id);
    expect(add(item.id, "other.png", "three").supersedes).toBeUndefined();
    expect(add(item.id, "image.png", "four", { commentId: comment.id }).supersedes).toBeUndefined();
    // A row read by id does not claim to know whether it was superseded.
    expect(attachments.getAttachment(first.id)!.supersededBy).toBeUndefined();
  });

  it("the last COMMITTED row is current even when its timestamp is older (concurrent uploads commit out of stamp order)", () => {
    const item = store.createWorkItem({ title: "supersede commit order" });
    const insert = (id: string, createdAt: string, content: string): void => {
      const stored = attachments.attachmentPath(sha(content));
      fs.mkdirSync(path.dirname(stored), { recursive: true });
      fs.writeFileSync(stored, content);
      db.prepare(
        `INSERT INTO work_item_attachments (id, work_item_id, comment_id, filename, mime, bytes, sha256, storage_path, uploaded_by, created_at)
         VALUES (?, ?, NULL, 'race.md', 'text/markdown', ?, ?, ?, 'operator', ?)`,
      ).run(id, item.id, content.length, sha(content), path.relative(path.join(process.env.HUNDREDFOLD_HOME!, "attachments"), stored), createdAt);
    };
    // B stamped t2 and committed first; A stamped t1 earlier but committed last.
    insert("wia_bbbbbbbbbbbb", "2026-01-01T00:00:02.000Z", "b committed first");
    insert("wia_aaaaaaaaaaaa", "2026-01-01T00:00:01.000Z", "a committed last");
    const current = attachments.listAttachments(item.id);
    expect(current.map((x) => x.id)).toEqual(["wia_aaaaaaaaaaaa"]);
    expect(current[0].earlierVersions).toEqual(["wia_bbbbbbbbbbbb"]);
    expect(attachments.listAttachments(item.id, { includeSuperseded: true }).map((x) => [x.id, x.supersededBy])).toEqual([
      ["wia_aaaaaaaaaaaa", null],
      ["wia_bbbbbbbbbbbb", "wia_aaaaaaaaaaaa"],
    ]);
    // The next upload chains off the last committed row, matching the list.
    const next = add(item.id, "race.md", "c");
    expect(next.supersedes).toBe("wia_aaaaaaaaaaaa");
  });

  it("a different filename still adds a second current row", () => {
    const item = store.createWorkItem({ title: "supersede distinct" });
    const a = add(item.id, "a.md", "same bytes");
    const b = add(item.id, "b.md", "same bytes");
    expect(attachments.listAttachments(item.id).map((x) => x.id)).toEqual([a.id, b.id]);
    expect(attachments.listAttachments(item.id)[0].earlierVersions).toBeUndefined();
  });

  it("a comment-scoped attach is never superseded, nor does it supersede the Todo's file", () => {
    const item = store.createWorkItem({ title: "supersede comments" });
    const c1 = comments.addComment({ workItemId: item.id, body: "one", author: "operator", authorKind: "operator" });
    const c2 = comments.addComment({ workItemId: item.id, body: "two", author: "operator", authorKind: "operator" });
    const onItem = add(item.id, "shot.png", "item bytes");
    const on1 = add(item.id, "shot.png", "comment one bytes", { commentId: c1.id });
    const on2 = add(item.id, "shot.png", "comment two bytes", { commentId: c2.id });
    const on2Again = add(item.id, "shot.png", "comment two bytes v2", { commentId: c2.id });
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((x) => x.id)).toEqual([onItem.id, on1.id, on2.id, on2Again.id]);
    expect(listed.every((x) => x.supersededBy === null)).toBe(true);
  });

  it("is scoped to one Todo: the same filename on another Todo is unaffected", () => {
    const one = store.createWorkItem({ title: "scope one" });
    const two = store.createWorkItem({ title: "scope two" });
    const a = add(one.id, "n.md", "x1");
    const b = add(two.id, "n.md", "x2");
    expect(attachments.listAttachments(one.id).map((x) => x.id)).toEqual([a.id]);
    expect(attachments.listAttachments(two.id).map((x) => x.id)).toEqual([b.id]);
  });

  it("re-attaching never lets a non-uploader destroy the earlier version: its bytes survive and only its uploader may remove it", () => {
    const item = store.createWorkItem({ title: "supersede authority" });
    const mine = add(item.id, "n.md", "lead's version", { uploader: LEAD });
    const theirs = add(item.id, "n.md", "dev's version", { uploader: DEV });
    expect(attachments.listAttachments(item.id).map((x) => x.id)).toEqual([theirs.id]);
    expect(() => attachments.removeAttachment(mine.id, DEV)).toThrow(/only the uploader/);
    expect(fs.readFileSync(attachments.getAttachment(mine.id)!.storagePath, "utf8")).toBe("lead's version");
  });

  it("removing the current row makes the previous version current again", () => {
    const item = store.createWorkItem({ title: "supersede undo" });
    const v1 = add(item.id, "n.md", "keep me");
    const v2 = add(item.id, "n.md", "oops");
    attachments.removeAttachment(v2.id, OPERATOR);
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((x) => x.id)).toEqual([v1.id]);
    expect(listed[0].supersededBy).toBeNull();
    expect(listed[0].earlierVersions).toBeUndefined();
  });

  it("an identical re-attach of the same name is still one current row (older duplicate is superseded)", () => {
    const item = store.createWorkItem({ title: "supersede identical" });
    add(item.id, "n.md", "same");
    const again = add(item.id, "n.md", "same");
    expect(attachments.listAttachments(item.id).map((x) => x.id)).toEqual([again.id]);
  });
});

describe("replacing a named attachment", () => {
  const add = (itemId: string, filename: string, content: string, uploader: typeof OPERATOR | typeof LEAD | typeof DEV = OPERATOR, mime?: string) =>
    attachments.addAttachment({ workItemId: itemId, filename, mime, stagedPath: stage(content), uploader });
  const replace = (itemId: string, replaces: string, content: string, extra: { filename?: string; uploader?: typeof OPERATOR | typeof LEAD | typeof DEV; commentId?: string } = {}) =>
    attachments.addAttachment({
      workItemId: itemId,
      replaces,
      filename: extra.filename,
      commentId: extra.commentId,
      stagedPath: stage(content),
      uploader: extra.uploader ?? OPERATOR,
    });
  const addedEvents = (itemId: string) =>
    (db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ? AND kind = 'attachment_added' ORDER BY rowid").all(itemId) as Array<{ detail: string }>).map(
      (e) => JSON.parse(e.detail) as Record<string, unknown>,
    );
  const rowCount = (itemId: string) => attachments.listAttachments(itemId, { includeSuperseded: true }).length;

  it("keeps the target's name and type, makes the new file current and the old one an earlier version", () => {
    const item = store.createWorkItem({ title: "replace keeps name" });
    const v1 = add(item.id, "plan.pdf", "old bytes", LEAD, "application/pdf");
    const v2 = replace(item.id, v1.id, "new bytes, longer", { uploader: LEAD });

    expect(v2.filename).toBe("plan.pdf");
    expect(v2.mime).toBe("application/pdf");
    expect(v2.supersedes).toBe(v1.id);
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((a) => a.id)).toEqual([v2.id]);
    expect(listed[0].earlierVersions).toEqual([v1.id]);
    expect(fs.readFileSync(listed[0].storagePath, "utf8")).toBe("new bytes, longer");
    expect(fs.readFileSync(attachments.getAttachment(v1.id)!.storagePath, "utf8")).toBe("old bytes");
    expect(addedEvents(item.id).at(-1)).toMatchObject({ attachmentId: v2.id, replaces: v1.id, supersedes: v1.id });
  });

  it("under a new filename renames the whole version chain, so the earlier versions follow it", () => {
    const item = store.createWorkItem({ title: "replace renames" });
    const v1 = add(item.id, "draft.md", "one");
    const v2 = add(item.id, "draft.md", "two");
    const v3 = replace(item.id, v2.id, "three", { filename: "final.md" });

    expect(v3.filename).toBe("final.md");
    expect(v3.supersedes).toBe(v2.id);
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((a) => [a.id, a.filename])).toEqual([[v3.id, "final.md"]]);
    expect(listed[0].earlierVersions).toEqual([v1.id, v2.id]);
    expect(attachments.getAttachment(v1.id)!.filename).toBe("final.md");
    expect(addedEvents(item.id).at(-1)).toMatchObject({ replaces: v2.id, renamedFrom: "draft.md" });
  });

  it("removing the replacement brings the replaced version back as current", () => {
    const item = store.createWorkItem({ title: "replace then undo" });
    const v1 = add(item.id, "n.md", "keep me");
    const v2 = replace(item.id, v1.id, "oops");
    attachments.removeAttachment(v2.id, OPERATOR);
    const listed = attachments.listAttachments(item.id);
    expect(listed.map((a) => a.id)).toEqual([v1.id]);
    expect(listed[0].earlierVersions).toBeUndefined();
  });

  it("is uploader-or-operator, the same rule as removal: a refused replace leaves everything as it was", () => {
    const item = store.createWorkItem({ title: "replace authority" });
    const mine = add(item.id, "n.md", "lead's", LEAD);
    expect(() => replace(item.id, mine.id, "dev's", { uploader: DEV })).toThrow(/only the uploader \(or the operator\) may replace/);
    expect(() => attachments.removeAttachment(mine.id, DEV)).toThrow(/only the uploader \(or the operator\) may remove/);
    expect(attachments.listAttachments(item.id, { includeSuperseded: true }).map((a) => a.id)).toEqual([mine.id]);
    expect(fs.readFileSync(attachments.getAttachment(mine.id)!.storagePath, "utf8")).toBe("lead's");
    expect(replace(item.id, mine.id, "operator's").supersedes).toBe(mine.id);
  });

  it("refuses an unchanged file, an unknown or foreign target, a superseded target, a comment attachment, and a taken name — nothing changes", () => {
    const item = store.createWorkItem({ title: "replace refusals" });
    const other = store.createWorkItem({ title: "replace refusals other" });
    const a = add(item.id, "a.txt", "alpha");
    add(item.id, "b.txt", "beta");
    const foreign = add(other.id, "a.txt", "elsewhere");
    const comment = comments.addComment({ workItemId: item.id, body: "see file", author: "operator", authorKind: "operator" });
    const onComment = attachments.addAttachment({ workItemId: item.id, commentId: comment.id, filename: "c.txt", stagedPath: stage("on comment"), uploader: OPERATOR });
    const before = rowCount(item.id);

    expect(() => replace(item.id, a.id, "alpha")).toThrow(/identical to attachment/);
    expect(() => replace(item.id, "wia_000000000000", "x")).toThrow(/not found on Todo/);
    expect(() => replace(item.id, foreign.id, "x")).toThrow(/not found on Todo/);
    expect(() => replace(item.id, onComment.id, "x")).toThrow(/comment attachments are not versioned/);
    expect(() => replace(item.id, a.id, "x", { filename: "b.txt" })).toThrow(/already has a file named "b.txt"/);
    expect(() => replace(item.id, a.id, "x", { commentId: comment.id })).toThrow(/cannot be combined with commentId/);
    const a2 = replace(item.id, a.id, "alpha, revised");
    expect(() => replace(item.id, a.id, "again")).toThrow(/already replaced by/);

    expect(rowCount(item.id)).toBe(before + 1); // only the one valid replace landed
    expect(attachments.listAttachments(item.id).find((x) => x.id === a2.id)?.earlierVersions).toEqual([a.id]);
    expect(fs.readFileSync(attachments.getAttachment(foreign.id)!.storagePath, "utf8")).toBe("elsewhere");
  });

  it("an identical file under a new name is a rename the user asked for, not 'unchanged'", () => {
    const item = store.createWorkItem({ title: "replace rename same bytes" });
    const v1 = add(item.id, "old-name.txt", "same bytes");
    const v2 = replace(item.id, v1.id, "same bytes", { filename: "new-name.txt" });
    expect(attachments.listAttachments(item.id).map((a) => [a.id, a.filename])).toEqual([[v2.id, "new-name.txt"]]);
  });

  it("refuses an oversized replacement and leaves the attachment untouched, staged file consumed", () => {
    const item = store.createWorkItem({ title: "replace too big" });
    const v1 = add(item.id, "big.bin", "small");
    const staged = stage(Buffer.alloc(attachments.ATTACHMENT_MAX_BYTES + 1));
    expect(() =>
      attachments.addAttachment({ workItemId: item.id, replaces: v1.id, stagedPath: staged, uploader: OPERATOR }),
    ).toThrow(/25 MB/);
    expect(fs.existsSync(staged)).toBe(false);
    expect(attachments.listAttachments(item.id).map((a) => a.id)).toEqual([v1.id]);
    expect(fs.readFileSync(attachments.getAttachment(v1.id)!.storagePath, "utf8")).toBe("small");
  });
});

describe("additive self-heal (6th entry)", () => {
  function freshV2(file: string): Database.Database {
    const fresh = new Database(file);
    migrate.registerWorkItemIdentityFunctions(fresh);
    migrate.migrateWorkItemsSchema(fresh, "absent");
    return fresh;
  }

  it("boots a v2 DB missing work_item_attachments additively — no rebuild, no refusal", () => {
    const file = path.join(tmp, "registry-heal-attach.db");
    const fresh = freshV2(file);
    fresh.exec("DROP TABLE work_item_attachments");
    fresh.close();

    expect(migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const reopened = new Database(file);
    migrate.registerWorkItemIdentityFunctions(reopened);
    expect(migrate.migrateWorkItemsSchema(reopened).rebuilt).toBe(false);
    migrate.verifyCurrentWorkItemSchema(reopened);
    reopened.close();
  });

  it("still refuses a wrong-shape attachments table at preflight", () => {
    const file = path.join(tmp, "registry-heal-attach-wrongshape.db");
    const fresh = freshV2(file);
    fresh.exec("DROP TABLE work_item_attachments");
    fresh.exec("CREATE TABLE work_item_attachments (whatever TEXT)");
    fresh.close();
    expect(() => migrate.preflightWorkItemsDatabase(file)).toThrow(/Unsupported prerelease/);
  });
});

describe("verifier refusals", () => {
  const base = "2026-07-01T00:00:00.000Z";

  function withItem(file: string, fn: (fresh: Database.Database, id: string) => void): void {
    const fresh = new Database(file);
    migrate.registerWorkItemIdentityFunctions(fresh);
    migrate.migrateWorkItemsSchema(fresh, "absent");
    const claim = migrate.allocateWorkItemId(fresh, base, "ACM");
    migrate.useWorkItemAllocationClaim(fresh, claim, () => {
      fresh.prepare(
        `INSERT INTO work_items (id, title, status, priority, version, source, rounds, created_by, root_id, depth, created_at, updated_at)
         VALUES (?, 'host', 'backlog', 2, 1, 'human', 0, 'operator', ?, 0, ?, ?)`,
      ).run(claim.id, claim.id, base, base);
    });
    fn(fresh, claim.id);
    fresh.close();
  }

  function forgeAttachment(fresh: Database.Database, itemId: string, opts: { commentId?: string | null; sha?: string } = {}): void {
    // Forge corruption a well-behaved connection cannot produce (better-sqlite3
    // enforces foreign keys) — the verifier must still catch external writers.
    fresh.pragma("foreign_keys = OFF");
    const digest = opts.sha ?? sha(`forge-${itemId}-${opts.commentId ?? ""}`);
    fresh.prepare(
      `INSERT INTO work_item_attachments (id, work_item_id, comment_id, filename, mime, bytes, sha256, storage_path, uploaded_by, created_at)
       VALUES ('wia_${createHash("sha1").update(digest).digest("hex").slice(0, 12)}', ?, ?, 'f', 'text/plain', 1, ?, ?, 'operator', ?)`,
    ).run(itemId, opts.commentId ?? null, digest, `${digest.slice(0, 2)}/${digest}`, base);
  }

  it("refuses an attachment row referencing a missing item", () => {
    withItem(path.join(tmp, "registry-att-dangle.db"), (fresh) => {
      forgeAttachment(fresh, "ACM-9");
      expect(() => migrate.verifyCurrentWorkItemSchema(fresh)).toThrow(/Unsupported prerelease/);
    });
  });

  it("refuses a comment-scoped row whose comment belongs to a DIFFERENT item (or is missing)", () => {
    withItem(path.join(tmp, "registry-att-xcomment.db"), (fresh, id) => {
      forgeAttachment(fresh, id, { commentId: "wic_ffffffffffff" });
      expect(() => migrate.verifyCurrentWorkItemSchema(fresh)).toThrow(/Unsupported prerelease/);
    });
  });

  it("refuses a malformed sha256", () => {
    withItem(path.join(tmp, "registry-att-sha.db"), (fresh, id) => {
      forgeAttachment(fresh, id, { sha: "Z".repeat(64) }); // 64 chars, but not hex
      expect(() => migrate.verifyCurrentWorkItemSchema(fresh)).toThrow(/Unsupported prerelease/);
    });
  });
});
