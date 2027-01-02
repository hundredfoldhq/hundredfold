/**
 * Keeps what a call hears in the order it was said. A transcript comes back when
 * the provider has it, not in the order the words were spoken, so each utterance
 * takes its place as it opens, and its words are handled only once every earlier
 * one has been. One with no words is owed no place and waits for none. The
 * places outlive a capture: after a lost connection, what the old one is still
 * recognising stays ahead of what the new one hears.
 */
import type { FinishedUtterance } from "./utterance-capture.js";

interface Place {
  id: string;
  /** What to do with the outcome; null until recognition has one. */
  handle: (() => void | Promise<void>) | null;
  /** The transcript, when it has words. */
  heard: FinishedUtterance | null;
}

export class SpokenOrder {
  private places: Place[] = [];
  /** Places whose turn has come, until their handling starts. */
  private readonly due = new Set<Place>();
  /** Outcomes are handled one at a time. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly onError: (error: unknown) => void) {}

  /** Whether an outcome is known and not yet handled. */
  get pending(): boolean {
    return this.due.size > 0 || this.places.some((place) => place.handle !== null);
  }

  /** An utterance began: it is ahead of every one that begins after it. */
  open(id: string): void {
    this.places.push({ id, handle: null, heard: null });
  }

  /** The utterance has words: handled in its place. Nothing happens for one already dropped or taken. */
  settle(utterance: FinishedUtterance, handle: () => void | Promise<void>): void {
    const place = this.places.find((other) => other.id === utterance.id);
    if (!place) return;
    place.handle = handle;
    place.heard = utterance;
    this.release();
  }

  /**
   * The utterance has no words, or failed: it leaves the line and waits for nothing still being recognised. Words it
   * was ahead of go first, as they are what answers an interruption it may have claimed.
   */
  pass(id: string, handle: () => void | Promise<void>): void {
    const place = this.places.find((other) => other.id === id);
    if (!place) return;
    this.drop(id);
    place.handle = handle;
    this.run(place);
  }

  /** The utterance will have no outcome: those behind it no longer wait for it. */
  drop(id: string): void {
    this.places = this.places.filter((place) => place.id !== id);
    this.release();
  }

  /** Empty the line, returning the transcripts not yet being handled, in spoken order. */
  takeHeld(): FinishedUtterance[] {
    const waiting = [...this.due, ...this.places.splice(0)];
    this.due.clear();
    return waiting.flatMap((place) => (place.heard ? [place.heard] : []));
  }

  private release(): void {
    while (this.places[0]?.handle) this.run(this.places.shift()!);
  }

  private run(place: Place): void {
    this.due.add(place);
    this.tail = this.tail.then(() => (this.due.delete(place) ? place.handle!() : undefined)).catch(this.onError);
  }
}
