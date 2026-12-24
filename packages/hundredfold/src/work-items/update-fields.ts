import { createHash } from 'node:crypto';
import type { UpdateWorkItemInput, WorkItem } from './store.js';

/** The metadata pen's columns, and the fingerprint its idempotency receipts key on.
 *  Moved out of `store.ts` to pay for that file's size budget. */
export const UPDATE_FIELD_COLUMNS: Readonly<Record<Exclude<keyof UpdateWorkItemInput, 'startAt' | 'humanAssignee' | 'dueDateOnly' | 'startDateOnly' | 'projectId'>, string>> = {
  title: 'title',
  body: 'body',
  assignee: 'assignee',
  department: 'department',
  priority: 'priority',
  rank: 'rank',
  // Appended AFTER the original six so pre-slice-4 idempotency-receipt
  // fingerprints (key order feeds the canonical JSON) stay byte-stable.
  dueAt: 'due_at',
};

/** Every field the pen edits, in fingerprint order. `startAt` and `humanAssignee` have no column
 *  (start-date.ts and todo-people.ts hold them) and are appended last, so a receipt minted before
 *  they existed, which never names them, keeps its fingerprint. */
const UPDATE_FIELDS: ReadonlyArray<Exclude<keyof UpdateWorkItemInput, 'dueDateOnly' | 'startDateOnly' | 'projectId'>> = [
  ...(Object.keys(UPDATE_FIELD_COLUMNS) as Array<keyof typeof UPDATE_FIELD_COLUMNS>),
  'startAt',
  'humanAssignee',
];

/** Set only when true, after every field above, so a timed edit keeps its fingerprint. They describe a date
 *  rather than being a field of the Todo, so `calendar/precision.ts` says whether they change anything. */
const DATE_FLAGS = ['dueDateOnly', 'startDateOnly'] as const;

export function canonicalUpdateFingerprint(id: string, input: UpdateWorkItemInput, expectedVersion: number): string {
  const patch: Record<string, unknown> = {};
  for (const key of [...UPDATE_FIELDS, ...DATE_FLAGS]) {
    if (input[key] !== undefined) patch[key] = input[key];
  }
  // The project is appended last and only when named, so a receipt from before projects keeps its fingerprint.
  if (input.projectId !== undefined) patch.projectId = input.projectId;
  return createHash('sha256').update(JSON.stringify({ id, expectedVersion, patch })).digest('hex');
}

export function idempotencyKeyDigest(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function updateChangesItem(item: WorkItem, input: UpdateWorkItemInput): boolean {
  return UPDATE_FIELDS
    .some((key) => {
      if (input[key] === undefined) return false;
      return item[key] !== input[key];
    });
}
