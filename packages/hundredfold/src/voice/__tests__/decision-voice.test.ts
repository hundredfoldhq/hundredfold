import { describe, expect, it } from "vitest";
import type { VoiceDecisionFrame } from "../../shared/gateway-events.js";
import type { DecisionAnswerResult } from "../hub-types.js";
import {
  askedBy, chooseLine, confirmLine, DecisionCall, isHangup, matchConfirm, matchUtterance, resolutionOfCard, viewOfCard, type SpokenMatch, type VoiceDecisionView,
} from "../decision-voice.js";

const VIEW: VoiceDecisionView = {
  id: "dec_000000000001",
  question: "Which tenants go first?",
  options: [
    { n: 1, label: "Affected tenants first" },
    { n: 2, label: "Everyone at once" },
    { n: 3, label: "Staging only" },
  ],
  recommended: 2,
  allowOther: true,
};
const CLOSED: VoiceDecisionView = { ...VIEW, allowOther: false };

const option = (n: number): SpokenMatch => ({ kind: "option", n });
const NONE: SpokenMatch = { kind: "none" };

describe("matching the next utterance to a decision", () => {
  const cases: Array<[string, SpokenMatch]> = [
    // A number or an ordinal comes first.
    ["two", option(2)],
    ["Two.", option(2)],
    ["2", option(2)],
    ["number two", option(2)],
    ["option two", option(2)],
    ["Option 3", option(3)],
    ["the second one", option(2)],
    ["second", option(2)],
    ["the first one", option(1)],
    ["2nd", option(2)],
    ["I'll go with option two", option(2)],
    ["let's go with the third one", option(3)],
    ["option two please", option(2)],
    // A label is matched whole, case-folded and without punctuation, or as "the <label> one".
    ["affected tenants first", option(1)],
    ["Everyone at once!", option(2)],
    ["the staging only one", option(3)],
    ["Staging, only.", option(3)],
    // The words that leave the decision open or read it again are not answers.
    ["cancel", { kind: "cancel" }],
    ["Decide later", { kind: "cancel" }],
    ["not now", { kind: "cancel" }],
    ["read the options", { kind: "reread" }],
    ["repeat", { kind: "reread" }],
    // A bare yes or no names nothing to send, and is never the operator's own answer, even where Other is allowed.
    ["yes", { kind: "control" }],
    ["Yes!", { kind: "control" }],
    ["yes please", { kind: "control" }],
    ["no", { kind: "control" }],
    ["nope", { kind: "control" }],
    ["send it", { kind: "control" }],
    // Leaving the call is conversation, never an answer.
    ["goodbye", { kind: "hangup" }],
    ["Bye.", { kind: "hangup" }],
    ["hang up", { kind: "hangup" }],
    ["goodbye hang up", { kind: "hangup" }],
    ["ok bye bye", { kind: "hangup" }],
    ["please end the call", { kind: "hangup" }],
    ["hang up the phone now", { kind: "hangup" }],
    // But words that merely contain them are the operator's own.
    ["yes but only on tuesday", { kind: "text", text: "yes but only on tuesday" }],
    ["goodbye cruel tuesday", { kind: "text", text: "goodbye cruel tuesday" }],
    ["by the way ship it", { kind: "text", text: "by the way ship it" }],
    // Nor are words that merely end in one: only the whole phrase is leaving.
    ["say goodbye", { kind: "text", text: "say goodbye" }],
    ["don't hang up", { kind: "text", text: "don't hang up" }],
    ["tell him goodbye", { kind: "text", text: "tell him goodbye" }],
    ["hang up on them", { kind: "text", text: "hang up on them" }],
    // Anything else is the operator's own words when Other is allowed.
    ["ship it on tuesday", { kind: "text", text: "ship it on tuesday" }],
    ["  Two weeks from now  ", { kind: "text", text: "Two weeks from now" }],
    // A number with no option behind it is not an option.
    ["five", { kind: "text", text: "five" }],
    ["option 4", { kind: "text", text: "option 4" }],
    ["", NONE],
  ];
  it.each(cases)("%j", (words, expected) => {
    expect(matchUtterance(words, VIEW)).toEqual(expected);
  });

  // Every number said every way: a phrase that works for "two" has to work for "one" and "three" too (the trailing
  // "one" of "the second one" is also the number in "option one").
  const NUMBERS: Array<[number, string[]]> = [[1, ["one", "first", "1", "1st"]], [2, ["two", "second", "2", "2nd"]], [3, ["three", "third", "3", "3rd"]]];
  const FRAMES = ["%", "option %", "number %", "choice %", "the % one", "% one", "option % please", "go with %", "i'll take number %", "let's go with option %", "the %", "% please"];
  const sayings = NUMBERS.flatMap(([n, names]) => names.flatMap((name) => FRAMES.map((frame): [string, number] => [frame.replace("%", name), n])));
  it.each(sayings)("%j names option %i", (words, n) => {
    // "the one" and "one one" style frames that make no sense for an ordinal are still read as the number they hold.
    expect(matchUtterance(words, VIEW)).toEqual(option(n));
  });

  it("never takes a control word or a hang-up phrase as an answer, whether or not Other is allowed", () => {
    for (const words of ["yes", "no", "goodbye", "hang up", "cancel"]) {
      for (const view of [VIEW, CLOSED]) expect(matchUtterance(words, view)).not.toMatchObject({ kind: "text" });
    }
    expect(matchUtterance("goodbye", CLOSED)).toEqual({ kind: "hangup" });
    expect(isHangup("Goodbye, hang up.")).toBe(true);
    expect(isHangup("goodbye cruel tuesday")).toBe(false);
    for (const words of ["say goodbye", "don't hang up", "tell him goodbye", "hang up on them"]) expect(isHangup(words)).toBe(false);
  });

  it("matches nothing when Other is not allowed and the words name no option", () => {
    expect(matchUtterance("ship it on tuesday", CLOSED)).toEqual(NONE);
    expect(matchUtterance("five", CLOSED)).toEqual(NONE);
    // The options and the control words still work.
    expect(matchUtterance("the second one", CLOSED)).toEqual(option(2));
    expect(matchUtterance("later", CLOSED)).toEqual({ kind: "cancel" });
  });

  it("takes a label over a control word, and refuses a label two options share", () => {
    const later: VoiceDecisionView = { ...CLOSED, options: [{ n: 1, label: "Later" }, { n: 2, label: "Now" }] };
    expect(matchUtterance("later", later)).toEqual(option(1));
    const twins: VoiceDecisionView = { ...CLOSED, options: [{ n: 1, label: "Retry" }, { n: 2, label: "Retry!" }] };
    expect(matchUtterance("retry", twins)).toEqual(NONE);
  });
});

describe("matching the words that answer a confirmation", () => {
  const cases: Array<[string, ReturnType<typeof matchConfirm>]> = [
    ["yes", "yes"], ["Yeah.", "yes"], ["send it", "yes"], ["Confirm", "yes"], ["Yes, please", "yes"],
    ["no", "no"], ["Nope!", "no"], ["wrong", "no"],
    ["cancel", "cancel"], ["later", "cancel"], ["not now", "cancel"], ["decide later", "cancel"],
    // Only the whole phrase counts: a yes inside other words, or something that is not a yes, is not one.
    ["yes option two", null], ["yes no", null], ["maybe", null], ["two", null], ["okay", null], ["sure", null], ["", null],
    ["no yes", null], ["I said yes yesterday", null],
  ];
  it.each(cases)("%j", (words, expected) => {
    expect(matchConfirm(words)).toBe(expected);
  });
});

describe("reading a decision card", () => {
  const payload = { ...VIEW, target: { kind: "chat", sessionId: "s1" }, asker: { sessionId: "s1", employee: null }, state: "open" };

  it("reads what the call needs and refuses what it cannot read out", () => {
    expect(viewOfCard(payload)).toEqual(VIEW);
    expect(viewOfCard({ ...payload, options: [{ n: 1, label: "Only" }] })).toBeNull();
    expect(viewOfCard({ ...payload, question: 3 })).toBeNull();
    expect(viewOfCard("decision")).toBeNull();
  });

  it("says what became of a decision that is not open, and who answered", () => {
    expect(resolutionOfCard(payload)).toBeNull();
    expect(resolutionOfCard({ ...payload, state: "withdrawn" })).toEqual({ state: "withdrawn" });
    expect(resolutionOfCard({ ...payload, state: "answered", answer: { by: "operator" } })).toEqual({ state: "answered", by: "operator" });
    expect(resolutionOfCard({ ...payload, state: "answered", answer: { by: { name: "Dana" } } })).toEqual({ state: "answered", by: "Dana" });
  });

  it("belongs to the attached session only", () => {
    expect(askedBy(payload, "s1")).toBe(true);
    expect(askedBy(payload, "other")).toBe(false);
    expect(askedBy({ ...payload, asker: { employee: null } }, "s1")).toBe(true);
  });
});

/** A call with its ports recorded: what it said, what it sent the client, and the answers it asked the service to record. */
function harness(result: DecisionAnswerResult = { ok: true }) {
  const said: string[] = [];
  const frames: VoiceDecisionFrame[] = [];
  const answers: Array<{ id: string; body: { option: number } | { text: string } }> = [];
  const state = { result, onAnswer: undefined as (() => void) | undefined, readable: true };
  const call = new DecisionCall({
    say: (text) => { said.push(text); },
    send: (frame) => { frames.push(frame); },
    readable: () => state.readable,
    answer: (id, body) => { answers.push({ id, body }); state.onAnswer?.(); return state.result; },
  });
  call.asked(VIEW);
  call.readOut();
  return { call, said, frames, answers, state };
}

describe("a call's decision state", () => {
  it("reads the decision out, then waits for an answer", () => {
    const { call, said, frames } = harness();
    expect(said).toEqual(["Which tenants go first? One: Affected tenants first. Two: Everyone at once. Three: Staging only. I'd go with option 2, Everyone at once. Or say something else."]);
    expect(frames).toEqual([{ type: "decision", decisionId: VIEW.id, phase: "listening", question: VIEW.question }]);
    expect(call.current).toEqual({ id: VIEW.id, phase: "listening" });
  });

  it.each<[string, (call: DecisionCall) => unknown]>([
    ["words", (call) => expect(call.hear("option two")).toBe(false)],
    ["a request to read it again", (call) => expect(call.hear("read the options")).toBe(false)],
    ["its answer, given elsewhere", (call) => call.resolvedElsewhere(VIEW.id, "answered", "Hal")],
    ["a tap", (call) => call.reply(VIEW.id, "yes")],
    ["a reconnection", (call) => call.clientBack()],
  ])("lets go of one the person may no longer read, and says nothing more of it, on %s", (_what, act) => {
    const { call, said, frames, answers, state } = harness();
    const heard = said.length;
    state.readable = false;
    act(call);
    expect(call.current).toBeNull();
    expect(said).toHaveLength(heard);
    expect(answers).toEqual([]);
    expect(JSON.stringify(frames)).not.toContain("Hal");
    expect(frames.at(-1)).toMatchObject({ phase: "idle" });
    call.asked(VIEW);
    expect(call.current).toBeNull();
  });

  it("does not read out one that closed to the person while it waited for the turn to end", () => {
    const { call, said, state } = harness();
    const heard = said.length;
    call.asked({ ...VIEW, id: "dec_000000000002" });
    state.readable = false;
    call.readOut();
    expect(said).toHaveLength(heard);
  });

  it("confirms the option it matched, fixes the choice, and answers only on a yes", () => {
    const { call, said, frames, answers } = harness();
    expect(call.hear("the second one")).toBe(true);
    expect(said.at(-1)).toBe("Send: option 2, Everyone at once?");
    expect(frames.at(-1)).toEqual({
      type: "decision", decisionId: VIEW.id, phase: "confirm", question: VIEW.question, choice: { option: 2, label: "Everyone at once", text: null },
    });
    expect(answers).toEqual([]);
    expect(call.hear("yes")).toBe(true);
    expect(answers).toEqual([{ id: VIEW.id, body: { option: 2 } }]);
    expect(said.at(-1)).toBe("Sent.");
    expect(frames.at(-1)).toMatchObject({ phase: "idle", resolved: "answered", by: "operator" });
    expect(call.current).toBeNull();
  });

  it("confirms free text in the operator's own words", () => {
    const { call, said, answers } = harness();
    expect(call.hear("ship it on tuesday")).toBe(true);
    expect(said.at(-1)).toBe("Send as your answer: 'ship it on tuesday'?");
    call.hear("yes");
    expect(answers).toEqual([{ id: VIEW.id, body: { text: "ship it on tuesday" } }]);
  });

  it("says it did not match, reads the options again, and answers nothing, when Other is off", () => {
    const said: string[] = [];
    const answers: unknown[] = [];
    const call = new DecisionCall({ say: (t) => { said.push(t); }, send: () => undefined, readable: () => true, answer: (...a) => { answers.push(a); return { ok: true }; } });
    call.asked(CLOSED);
    call.readOut();
    expect(call.hear("something else entirely")).toBe(true);
    expect(said.slice(1)).toEqual(["That didn't match an option.", said[0]]);
    expect(answers).toEqual([]);
  });

  it("reads the options again after a no, and sends nothing", () => {
    const { call, said, answers } = harness();
    call.hear("option one");
    call.hear("no");
    expect(said.at(-1)).toBe(said[0]);
    expect(call.current?.phase).toBe("listening");
    expect(answers).toEqual([]);
  });

  it("leaves the decision open on a cancel, and carries on as ordinary conversation", () => {
    const { call, said, frames, answers } = harness();
    call.hear("option one");
    expect(call.hear("cancel")).toBe(true);
    expect(said.at(-1)).toBe("OK, it's still open.");
    expect(frames.at(-1)).toMatchObject({ phase: "idle" });
    expect(frames.at(-1)?.resolved).toBeUndefined();
    // What is said next is not the decision's.
    expect(call.hear("what's the weather")).toBe(false);
    expect(call.hear("yes")).toBe(false);
    expect(answers).toEqual([]);
  });

  it("reads a cancelled decision again on request, and only then", () => {
    const { call, said } = harness();
    call.hear("cancel");
    expect(call.hear("two")).toBe(false);
    expect(call.hear("read the options")).toBe(true);
    expect(said.at(-1)).toBe(said[0]);
    expect(call.current?.phase).toBe("listening");
  });

  it("does not take utterances before the read-out is spoken", () => {
    const said: string[] = [];
    const call = new DecisionCall({ say: (t) => { said.push(t); }, send: () => undefined, readable: () => true, answer: () => ({ ok: true }) });
    call.asked(VIEW);
    expect(call.readOutDue).toBe(true);
    expect(call.hear("two")).toBe(false);
    expect(said).toEqual([]);
  });

  it("takes anything that is not a yes at the confirmation as no answer, and keeps the choice", () => {
    const { call, said, answers } = harness();
    call.hear("option two");
    for (const words of ["maybe", "yes option three", "two", "okay", "sure", "what", "yes no"]) call.hear(words);
    expect(answers).toEqual([]);
    expect(said.filter((line) => line.startsWith("Say yes"))).not.toHaveLength(0);
    call.hear("yes");
    expect(answers).toEqual([{ id: VIEW.id, body: { option: 2 } }]);
  });

  it("never answers without a yes, whatever is said and tapped", () => {
    const words = ["two", "option three", "yes please maybe", "no", "nope", "cancel", "later", "ship it", "read the options", "okay", "sure", "go ahead", "do it", "1", "ok"];
    for (const first of words) {
      const { call, answers } = harness();
      call.hear(first);
      for (const next of words) call.hear(next);
      call.reply(VIEW.id, "no");
      call.reply(VIEW.id, "cancel");
      expect(answers, `after ${JSON.stringify(first)}`).toEqual([]);
    }
  });

  it("answers a tap on Yes as it answers the spoken word, and a tap on No or Cancel as theirs", () => {
    const spoken = harness();
    spoken.call.hear("two");
    spoken.call.hear("yes");

    const tapped = harness();
    tapped.call.hear("two");
    tapped.call.reply(VIEW.id, "yes");
    expect(tapped.answers).toEqual(spoken.answers);
    expect(tapped.said).toEqual(spoken.said);
    expect(tapped.frames).toEqual(spoken.frames);

    const no = harness();
    no.call.hear("two");
    no.call.reply(VIEW.id, "no");
    expect(no.said.at(-1)).toBe(no.said[0]);
    expect(no.answers).toEqual([]);

    const cancel = harness();
    cancel.call.hear("two");
    cancel.call.reply(VIEW.id, "cancel");
    expect(cancel.said.at(-1)).toBe("OK, it's still open.");
    expect(cancel.answers).toEqual([]);
  });

  it("asks for a choice, shortly, when the first thing said is a bare yes or no, and sends nothing", () => {
    const { call, said, frames, answers } = harness();
    const before = { said: [...said], frames: [...frames] };
    for (const words of ["yes", "No.", "nope", "send it"]) expect(call.hear(words)).toBe(true);
    expect(said.slice(before.said.length)).toEqual(Array(4).fill("Say 1, 2 or 3 to choose, say something else, or cancel."));
    expect(frames).toEqual(before.frames);
    expect(answers).toEqual([]);
    expect(call.current).toEqual({ id: VIEW.id, phase: "listening" });
    // Nothing was fixed: the next thing said is still taken as the answer.
    expect(call.hear("two")).toBe(true);
    expect(frames.at(-1)).toMatchObject({ phase: "confirm", choice: { option: 2 } });
    expect(chooseLine(CLOSED)).toBe("Say 1, 2 or 3 to choose or cancel.");
  });

  it("leaves a hang-up phrase to the conversation, listening or confirming, and the decision as it was", () => {
    const { call, said, frames, answers } = harness();
    const before = { said: [...said], frames: [...frames] };
    expect(call.hear("goodbye hang up")).toBe(false);
    expect({ said, frames }).toEqual(before);
    expect(call.current).toEqual({ id: VIEW.id, phase: "listening" });
    call.hear("two");
    const confirming = { said: [...said], frames: [...frames] };
    expect(call.hear("bye")).toBe(false);
    expect({ said, frames }).toEqual(confirming);
    expect(call.current).toEqual({ id: VIEW.id, phase: "confirm" });
    expect(answers).toEqual([]);
    // A cancel is still a cancel, and the decision goes quiet.
    expect(call.hear("cancel")).toBe(true);
    expect(call.current).toEqual({ id: VIEW.id, phase: "dormant" });
  });

  it("ignores a reply that is not for the pending confirmation", () => {
    const { call, said, frames, answers } = harness();
    const before = { said: [...said], frames: [...frames] };
    // Listening, not confirming: a stale Yes or Cancel tap changes nothing, and the call still takes the next answer.
    call.reply(VIEW.id, "yes");
    call.reply(VIEW.id, "cancel");
    expect({ said, frames }).toEqual(before);
    expect(answers).toEqual([]);
    // Another decision.
    call.hear("two");
    expect(frames.at(-1)).toMatchObject({ phase: "confirm" });
    const confirming = { said: [...said], frames: [...frames] };
    call.reply("dec_00000000ffff", "yes");
    expect(answers).toEqual([]);
    expect({ said, frames }).toEqual({ said: confirming.said, frames: confirming.frames });
    expect(before.said).toHaveLength(1);
    // Once it is over, a late tap is nothing.
    call.reply(VIEW.id, "cancel");
    call.reply(VIEW.id, "yes");
    expect(answers).toEqual([]);
  });

  it("drops the choice and says so when the decision is answered elsewhere during the confirmation", () => {
    const { call, said, frames, answers } = harness();
    call.hear("two");
    call.resolvedElsewhere(VIEW.id, "answered", "Dana");
    expect(said.at(-1)).toBe("That was answered by Dana.");
    expect(frames.at(-1)).toEqual({ type: "decision", decisionId: VIEW.id, phase: "idle", question: VIEW.question, resolved: "answered", by: "Dana" });
    expect(call.current).toBeNull();
    // The yes that comes after is nothing: no choice is left to send, spoken or tapped.
    expect(call.hear("yes")).toBe(false);
    call.reply(VIEW.id, "yes");
    expect(answers).toEqual([]);
  });

  it("names the operator as you, and a withdrawn decision as withdrawn", () => {
    const answered = harness();
    answered.call.resolvedElsewhere(VIEW.id, "answered", "operator");
    expect(answered.said.at(-1)).toBe("That was answered by you.");
    const withdrawn = harness();
    withdrawn.call.resolvedElsewhere(VIEW.id, "withdrawn");
    expect(withdrawn.said.at(-1)).toBe("That decision was withdrawn.");
    expect(withdrawn.frames.at(-1)).toMatchObject({ phase: "idle", resolved: "withdrawn" });
  });

  it("forgets a cancelled or unread decision that is resolved, without a word", () => {
    const { call, said, frames } = harness();
    call.hear("cancel");
    const spoken = said.length;
    const sent = frames.length;
    call.resolvedElsewhere(VIEW.id, "answered", "operator");
    expect(said).toHaveLength(spoken);
    expect(frames).toHaveLength(sent);
    expect(call.current).toBeNull();
  });

  it("does not announce its own answer as one from elsewhere", () => {
    const { call, said, state } = harness();
    // The service writes the card's patch while it records the answer, before it returns.
    state.onAnswer = () => call.resolvedElsewhere(VIEW.id, "answered", "operator");
    call.hear("two");
    call.hear("yes");
    expect(said.filter((line) => line.startsWith("That was answered"))).toEqual([]);
    expect(said.at(-1)).toBe("Sent.");
  });

  it("says who got there first when the answer is refused because the decision was already resolved", () => {
    const { call, said, frames } = harness({ ok: false, code: "decision_resolved", resolved: { state: "answered", by: "Dana" } });
    call.hear("two");
    call.hear("yes");
    expect(said.at(-1)).toBe("That was answered by Dana.");
    expect(frames.at(-1)).toMatchObject({ phase: "idle", resolved: "answered", by: "Dana" });
    expect(call.current).toBeNull();
  });

  it("says it could not send when the session is gone, and leaves the decision open", () => {
    const { call, said, frames } = harness({ ok: false, code: "decision_asker_gone" });
    call.hear("two");
    call.hear("yes");
    expect(said.at(-1)).toBe("That session is gone, so it couldn't be sent. The decision is still open.");
    expect(frames.at(-1)).toMatchObject({ phase: "idle" });
    expect(frames.at(-1)?.resolved).toBeUndefined();
    expect(call.current?.phase).toBe("dormant");
  });

  it("holds one decision at a time: a newer one replaces a pending one and clears the client's buttons", () => {
    const { call, frames } = harness();
    call.hear("two");
    const next: VoiceDecisionView = { ...VIEW, id: "dec_000000000002", question: "And then?" };
    call.asked(next);
    expect(frames.at(-1)).toMatchObject({ decisionId: VIEW.id, phase: "idle" });
    expect(call.current).toEqual({ id: next.id, phase: "due" });
  });

  it("builds the confirmation for an option and for free text", () => {
    expect(confirmLine({ option: 1, label: "Affected tenants first", text: null })).toBe("Send: option 1, Affected tenants first?");
    expect(confirmLine({ option: null, label: null, text: "wait a day" })).toBe("Send as your answer: 'wait a day'?");
  });
});
