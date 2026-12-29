import path from "node:path";
import { logger } from "../shared/logger.js";
import {
  attachmentDisplayName,
  type AttachmentTurn,
  type DeliveredAttachments,
  nameRemoteAttachments,
  readScopedAttachment,
  reportUndelivered,
  SCOPED_ATTACHMENTS_DIR,
} from "../shared/remote-attachments.js";
import { shq, SSH_CONNECTION_FAILED, sshRun } from "./remote-stage.js";

/**
 * A remote turn's attachments, put where the remote session can open them.
 *
 * An unscoped session reads them through its link farm over the mounted gateway home
 * (shared/remote-attachments.ts). A department-scoped session's home links nothing, and
 * must not: `uploads/` holds every session's files. So this turn's files, and only
 * those, are copied over ssh into that session's own home. A file that cannot be
 * delivered does not fail the turn: it is left out of the list, and both the agent
 * (in the message) and the operator (by a notice in the chat) are told.
 */

/** Budget for one file: {@link SCOPED_ATTACHMENT_MAX_BYTES} over a slow link. */
const DELIVERY_TIMEOUT_MS = 5 * 60_000;

/**
 * Write stdin to `<home>/chat-attachments/<name>`, mode 0600, whole or not at all: a
 * transfer cut short ends `cat` cleanly, so the size is checked before the rename.
 *
 * Arguments: the session's home, the folder, the file name, and the size in bytes.
 */
export const SCOPED_ATTACHMENT_SCRIPT = `
set -eu
home=$1
dir="$home/$2"
name=$3
size=$4
fail() { echo "remote attachment: $*" >&2; exit 1; }
[ -d "$home" ] || fail "the session's stage is gone"
# A link here would carry the write out of this session's stage.
if [ -L "$dir" ]; then rm -f "$dir"; fi
mkdir -p "$dir"
chmod 700 "$dir"
dest="$dir/$name"
if [ -L "$dest" ]; then rm -f "$dest"; fi
[ ! -d "$dest" ] || fail "a directory stands where the file belongs"
# Named for this run: a stopped copy can still be draining here when the same file is sent again.
part="$dest.$$.part"
# Nothing of ours has this name yet; a link planted there would be written through.
rm -f "$part"
trap 'rm -f "$part"' EXIT
# PIPE too: with the client gone, reporting a failure would otherwise end the shell before that cleanup.
trap 'exit 1' HUP INT PIPE TERM
(umask 077; cat > "$part")
[ "$(wc -c < "$part")" -eq "$size" ] || fail "the file arrived incomplete"
mv -f "$part" "$dest"
`;

export interface AttachmentTarget {
  destination: string;
  /** The remote session's staged home, as that host names it. */
  sessionHome: string;
  /** The Hundredfold session id. */
  sessionId: string;
  /** Aborted when the turn is stopped: the copy under way ends and no more are started. */
  signal?: AbortSignal;
}

interface RemoteTurn extends AttachmentTurn {
  remoteDepartment?: string;
}

/**
 * The copy ended without an exit code (its budget ran out, or ssh was killed) or with ssh's own for a connection that
 * failed. The next file would likely wait as long.
 */
class CopyUnfinished extends Error {}

async function sendAttachment(requested: string, target: AttachmentTarget): Promise<string> {
  const { name, content } = readScopedAttachment(requested);
  const args = [target.sessionHome, SCOPED_ATTACHMENTS_DIR, name, String(content.length)];
  const command = ["sh", "-c", shq(SCOPED_ATTACHMENT_SCRIPT), "sh", ...args.map(shq)].join(" ");
  const res = await sshRun(target.destination, [command], { stdin: content, timeoutMs: DELIVERY_TIMEOUT_MS, signal: target.signal });
  if (res.code === null) throw new CopyUnfinished(res.stderr.trim() || "the copy to the host timed out");
  if (res.code === SSH_CONNECTION_FAILED) throw new CopyUnfinished(res.stderr.trim() || "the connection to the host failed");
  if (res.code !== 0) throw new Error(res.stderr.trim() || `the copy to the host failed (exit ${res.code})`);
  return path.posix.join(target.sessionHome, SCOPED_ATTACHMENTS_DIR, name);
}

/**
 * Copy each file in turn, one held in memory at a time, until done, the turn is stopped, or a copy does not finish.
 * Those in `held` go last, so that one of them not finishing never costs the message its own files; what was
 * delivered is listed in the order of `attachments` all the same.
 */
async function sendEach(attachments: readonly string[], held: ReadonlySet<string>, target: AttachmentTarget): Promise<{ delivered: string[]; failed: string[] }> {
  const sent = new Map<string, string>();
  const failed: string[] = [];
  const order = [...attachments.filter((file) => !held.has(file)), ...attachments.filter((file) => held.has(file))];
  for (const [index, requested] of order.entries()) {
    if (target.signal?.aborted) break;
    try {
      sent.set(requested, await sendAttachment(requested, target));
    } catch (err) {
      // A copy the stop cut off did not fail.
      if (target.signal?.aborted) break;
      const failure = `"${attachmentDisplayName(requested)}" (${err instanceof Error ? err.message : String(err)})`;
      logger.warn(`Session ${target.sessionId}: could not deliver an attachment to ${target.destination}: ${failure}`);
      failed.push(failure);
      if (err instanceof CopyUnfinished) {
        failed.push(...order.slice(index + 1).map((unsent) => `"${attachmentDisplayName(unsent)}" (not sent: the copy before it did not finish)`));
        break;
      }
    }
  }
  return { delivered: attachments.flatMap((file) => sent.get(file) ?? []), failed };
}

/**
 * `opts` with its attachments named as the remote session can open them (a copy;
 * `opts` is untouched), having copied them there for a department-scoped session.
 * An unscoped session's are renamed, and a refusal handled, as
 * {@link nameRemoteAttachments} does.
 */
export async function deliverRemoteAttachments<T extends RemoteTurn>(opts: T, target: AttachmentTarget): Promise<DeliveredAttachments<T>> {
  if (!opts.attachments?.length) return { opts, notices: [] };
  if (!opts.remoteDepartment) return nameRemoteAttachments(opts, target.sessionHome, target.sessionId);

  const { delivered, failed } = await sendEach(opts.attachments, new Set(opts.heldAttachments), target);
  // A stopped turn is not sent, so there is nothing to report about it.
  if (failed.length === 0 || target.signal?.aborted) return { opts: { ...opts, attachments: delivered }, notices: [] };
  return reportUndelivered(opts, delivered, failed);
}
