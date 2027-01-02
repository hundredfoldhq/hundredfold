/**
 * Keeps what a call hears in the order it was said. A transcript comes back when
 * the provider has it, not in the order the words were spoken, so each utterance
 * takes its place as it opens and is handled only once every earlier one has
 * been handled or dropped. The places outlive a capture: after a lost
 * connection, what the old one is still recognising stays ahead of what the new
 * one hears.
 */
import type { FinishedUtterance } from "./utterance-capture.js";

interface Place {
  id: string;
  /** What to do with the outcome; null until recognition has one. */
  handle: (() => void | Promise<void>) | null;
  /** The transcript, when the outcome is one. */
  heard: FinishedUtterance | null;
}

export class SpokenOrder {
  private places: Place[] = [];
  /** Outcomes are handled one at a time. */
  private tail: Promise<void> = Promise.resolve();
  /** Outcomes whose turn has come and whose handling has not started. */
  private due = 0;

  constructor(private readonly onError: (error: unknown) => void) {}

  /** Whether an outcome is known and not yet handled. */
  get pending(): boolean {
    return this.due > 0 || this.places.some((place) => place.handle !== null);
  }

  /** An utterance began: it is ahead of every one that begins after it. */
  open(id: string): void {
    this.places.push({ id, handle: null, heard: null });
  }

  /** Recognition is over for this utterance. Nothing happens for one already dropped or taken. */
  settle(id: string, handle: () => void | Promise<void>, heard: FinishedUtterance | null = null): void {
    const place = this.places.find((other) => other.id === id);
    if (!place) return;
    place.handle = handle;
    place.heard = heard;
    this.release();
  }

  /** The utterance will have no outcome: those behind it no longer wait for it. */
  drop(id: string): void {
    this.places = this.places.filter((place) => place.id !== id);
    this.release();
  }

  /** Empty the line, returning the transcripts that were waiting behind an earlier utterance. */
  takeHeld(): FinishedUtterance[] {
    return this.places.splice(0).flatMap((place) => (place.heard ? [place.heard] : []));
  }

  private release(): void {
    while (this.places[0]?.handle) {
      const handle = this.places.shift()!.handle!;
      this.due += 1;
      this.tail = this.tail.then(() => {
        this.due -= 1;
        return handle();
      }).catch(this.onError);
    }
  }
}
