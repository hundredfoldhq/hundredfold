/**
 * At most two turns at once for a board member (call C96), whatever they are: a chat, Todo work or a scheduler run. The third waits
 * for one to end and then runs, in the order it came. It is what lets the limit be passed by two turns and no more: a turn is
 * counted when it ends, and every turn that began before the limit was reached can still be running.
 *
 * Held in memory, as a running turn is: after a restart nothing is running and nothing is waiting.
 */
export const TURNS_AT_ONCE = 2;

interface Slots {
  running: number;
  waiting: Array<() => void>;
}

const people = new Map<string, Slots>();

export interface TurnSlot {
  /** Whether the turn had to wait for another to end. A turn that waited asks the check again: the month may have moved on. */
  waited: boolean;
  /** Gives the slot to the turn that has waited longest, or frees it. Safe to call twice. */
  release(): void;
}

/** Resolves when the person has fewer than two turns running, and counts this one. */
export async function takeTurnSlot(person: string): Promise<TurnSlot> {
  const slots = people.get(person) ?? { running: 0, waiting: [] };
  people.set(person, slots);
  let waited = false;
  if (slots.running >= TURNS_AT_ONCE) {
    waited = true;
    // The turn ahead hands its slot over as it ends, so `running` is not lowered and raised in between.
    await new Promise<void>((resolve) => slots.waiting.push(resolve));
  } else {
    slots.running += 1;
  }
  let released = false;
  return {
    waited,
    release() {
      if (released) return;
      released = true;
      const next = slots.waiting.shift();
      if (next) next();
      else {
        slots.running -= 1;
        if (slots.running === 0) people.delete(person);
      }
    },
  };
}

/** How many turns of this person are running and how many wait. */
export function turnsOf(person: string): { running: number; waiting: number } {
  const slots = people.get(person);
  return { running: slots?.running ?? 0, waiting: slots?.waiting.length ?? 0 };
}
