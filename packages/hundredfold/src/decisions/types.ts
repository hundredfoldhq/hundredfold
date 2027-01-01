/**
 * The decision wire shape and the stored row. A decision is one question put to the
 * operator by an agent session, with two to four numbered options. It targets the
 * asker's own chat or one Todo, and leaves `open` exactly once: answered, or withdrawn.
 */

export type DecisionState = "open" | "answered" | "withdrawn";
export type DecisionTargetKind = "chat" | "todo";
export type DecisionSurface = "chat" | "todo" | "needs-you" | "voice";
export type DecisionWithdrawReason = "asker" | "todo-moved" | "todo-closed";

export const DECISION_SURFACES: readonly DecisionSurface[] = ["chat", "todo", "needs-you", "voice"];

export interface DecisionOption {
  /** 1-based. The screen, the voice and the answer all name an option by this number. */
  n: number;
  label: string;
  detail?: string;
}

/** `operator`, or `user:<id>` for a board member. */
export type DecisionAnswerer = "operator" | `user:${string}`;

export interface DecisionRow {
  id: string;
  askerSessionId: string;
  askerEmployee: string | null;
  targetKind: DecisionTargetKind;
  targetKey: string;
  workItemId: string | null;
  commentId: string | null;
  question: string;
  options: DecisionOption[];
  recommended: number | null;
  allowOther: boolean;
  context: string | null;
  state: DecisionState;
  answerOption: number | null;
  answerText: string | null;
  answeredBy: DecisionAnswerer | null;
  answerSurface: DecisionSurface | null;
  answeredAt: string | null;
  /** The people behind the answer, as `session_people` keeps them (call C85); none for one recorded before they were kept. */
  answeredBehind: string[] | null;
  /** The session the gateway's token named when it answered, whose private marks go wherever the answer does (FR-078). */
  answeredMarksOf: string | null;
  deliveredTo: string | null;
  withdrawnReason: DecisionWithdrawReason | null;
  withdrawnAt: string | null;
  createdAt: string;
  version: number;
}

/** Who is reading a decision: it decides `viewer` and how an answerer is named. */
export type DecisionReader =
  | { kind: "operator" }
  /** A session (an agent): sees what the operator sees, but never answers. */
  | { kind: "agent" }
  | { kind: "member"; userId: string; /** Owner of the Todo's board: the only role that may answer. */ boardOwner: boolean };

export interface DecisionViewer {
  canAnswer: boolean;
  reason?: string;
}

export type DecisionWire = {
  id: string;
  target: { kind: "chat"; sessionId: string } | { kind: "todo"; workItemId: string; commentId: string };
  /** `sessionId` is the operator's to see: a member read omits the key. */
  asker: { sessionId?: string; employee: string | null };
  question: string;
  options: Array<{ n: number; label: string; detail?: string }>;
  recommended: number | null;
  allowOther: boolean;
  context: string | null;
  state: DecisionState;
  answer?: {
    option: number | null;
    label: string | null;
    text: string | null;
    /** `operator`, or the member: `{ userId, name }` to the operator, `{ name }` to a member (never a raw id). */
    by: "operator" | { userId?: string; name: string };
    surface: DecisionSurface;
    at: string;
  };
  withdrawn?: { reason: DecisionWithdrawReason; at: string };
  createdAt: string;
  viewer: DecisionViewer;
};

export const AGENTS_CANNOT_ANSWER_REASON = "Agents can't answer decisions";

export const DECISION_ID_PATTERN = /^dec_[0-9a-f]{12}$/;

export const CHAT_ONLY_OPERATOR_REASON = "Only the operator can answer chat decisions";
export const TODO_OWNERS_ONLY_REASON = "Only the operator and owners of this board can answer";
