import { NOBODY_WRITERS } from '../notes/human/authors.js';
import { listSessionsByWorkItem } from '../sessions/registry.js';
import { logger } from '../shared/logger.js';
import { addComment } from './comment-add.js';
import { isExecutionAttempt } from './link-role.js';

/** What every gateway shutdown and boot-time recovery writes on a session it cut off. */
const GATEWAY_INTERRUPTION = /^Interrupted: gateway /;

/**
 * Say why on the Todo the reconciler has just moved to `blocked` because a gateway
 * restart cut its run off. A run the restart resumes never gets here (it reads as
 * in flight), so this is one nothing is going to bring back by itself: over the
 * resume cap, resume nudges off, or a nudge that never landed. Once per attempt.
 */
export function noteRestartBlock(workItemId: string): void {
  try {
    const newest = listSessionsByWorkItem(workItemId).find(isExecutionAttempt);
    if (newest?.attemptOutcome !== 'interrupted' || !GATEWAY_INTERRUPTION.test(newest.lastError ?? '')) return;
    addComment({
      workItemId,
      author: 'hundredfold',
      authorKind: 'system',
      // Fixed words, ids and a name; the error is one of the gateway's own (GATEWAY_INTERRUPTION).
      writers: NOBODY_WRITERS,
      body: `Blocked: a gateway restart cut off the run working this Todo, and it has not been resumed.\n\n`
        + `Cause on the session: "${newest.lastError}". Session \`${newest.id}\`${newest.employee ? ` (${newest.employee})` : ''}: `
        + 'send it a message to carry on.',
      idempotencyKey: `restart-block:${workItemId}:${newest.id}:${newest.attemptTerminalVersion ?? 0}`,
    });
  } catch (error) {
    logger.warn(`Could not say on ${workItemId} why it was blocked: ${error instanceof Error ? error.message : String(error)}`);
  }
}
