/**
 * Which of a conversation's model requests are in its session's cost already.
 *
 * A Claude transcript only grows, and is read again after every turn, so what was counted has to be remembered. A
 * time alone cannot say it: an entry reaches the disk a little after its own timestamp, and a request still being
 * answered when the transcript is read has more output to come. So the requests of the last few minutes are listed.
 */
export interface CostMark {
  /** Requests that began before this are settled. By the clock that stamped the transcript, ms since the epoch. */
  from: number;
  /** Requests since then that are counted: the output tokens each was counted with, by request. */
  counted: Record<string, number>;
}
