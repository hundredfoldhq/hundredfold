import { initDb } from '../shared/db.js';
import { logger } from '../shared/logger.js';
import { DEPENDENCY_RELEASE_ACTOR } from './event-log.js';
import { dependencyBlockSql } from './dependency-wait.js';
import { getWorkItem } from './store.js';
import { transition } from './transitions.js';

/**
 * The release half of a dependency block.
 *
 * A `dependency` block keeps the Todo in `blocked`, where the board shows what
 * it waits on. Nothing else ends that wait: the blockers finishing is a fact the
 * Todo never hears about, so without this sweep it would sit in `blocked` until
 * somebody noticed.
 *
 * A Todo is released, to `backlog`, only when ALL of these hold:
 *   - it is `blocked` with a `dependency` block that was not an escalation;
 *   - it has at least one incoming `blocks` edge (a parent waiting on its own
 *     sub-tasks has none, and is not released on a guess);
 *   - every source of those edges is `done`. A cancelled blocker keeps it
 *     blocked: that is somebody's decision to make, not the sweep's;
 *   - it carries no unexpired park. A park is the caller's own "stay stopped until
 *     this date", so finished blockers do not override it: `park-expiry.ts` puts
 *     the Todo back when the date passes, and this sweep releases it from then on.
 *
 * It always goes to `backlog`; whether anything starts it is the dispatch's and
 * the board walk's call (`autoStart`). The mover is its own evidence-floor actor,
 * so the receipts of the session that declared the block cannot pull the
 * released Todo straight back to `executing` or `in_review`.
 */

/** Put one finished wait back in the queue. False when it moved first, or the move was refused. */
function releaseOne(id: string): boolean {
  const item = getWorkItem(id);
  if (!item || item.status !== 'blocked') return false;
  try {
    transition(id, 'backlog', DEPENDENCY_RELEASE_ACTOR, { detail: { reason: 'dependencies-finished' } });
    return true;
  } catch (err) {
    // One Todo that will not move must not stop the rest, nor the reconcile tick this runs in.
    logger.warn(`A Todo whose blockers are all done could not be re-queued: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/**
 * One pass: release every dependency wait whose blockers are all done. Returns
 * how many moved. Run by the work-item reconciler at boot and on every tick;
 * `now` is the clock a park is held against.
 */
export function releaseFinishedDependencies(now: Date = new Date()): number {
  const ids = initDb()
    .prepare(
      `SELECT w.id FROM work_items w
       WHERE ${dependencyBlockSql('w')}
         AND EXISTS (SELECT 1 FROM work_item_relations r WHERE r.dst_id = w.id AND r.kind = 'blocks')
         AND NOT EXISTS (SELECT 1 FROM work_item_relations r JOIN work_items s ON s.id = r.src_id
                         WHERE r.dst_id = w.id AND r.kind = 'blocks' AND s.status <> 'done')
         AND NOT EXISTS (SELECT 1 FROM work_item_stop_cause sc
                         WHERE sc.work_item_id = w.id AND strftime('%s', sc.parked_until) > strftime('%s', ?))
       ORDER BY w.id`,
    )
    .pluck()
    .all(now.toISOString()) as string[];
  let released = 0;
  for (const id of ids) if (releaseOne(id)) released++;
  return released;
}
