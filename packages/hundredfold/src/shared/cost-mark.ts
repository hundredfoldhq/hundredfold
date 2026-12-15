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
  /** `from` is by the gateway's clock instead: the transcript could not be read, so how far its own is off is not known. */
  gatewayClock?: true;
  /** Requests since then that are counted: the output tokens each was counted with, by request. */
  counted: Record<string, number>;
}

/** A mark as it is kept. A session has one for each conversation it has had: it can go back to an earlier one. */
export interface StoredCostMark {
  mark: CostMark;
  /** Goes up each time the mark is replaced. */
  revision: number;
}

/** The mark that goes with a cost, and the one that cost was counted from. A cost counted from a mark that has been
 *  replaced since covers requests another has counted, and is not recorded. */
export interface CostMarkUpdate {
  conversation: string;
  mark: CostMark;
  /** The revision counted from; 0 when there was no mark. */
  after: number;
}
