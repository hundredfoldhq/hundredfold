#!/usr/bin/env node
// What counts in an agent run, from the conversation as the engine stored it. runs.mjs uses it, and it
// can be run again over a result dir, with no model calls:
//
//   score.mjs <result dir>
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n"));

/** A line that names the test runner. */
const RUNS_TESTS = /\b(npm (run )?test|npm t\b|node --test)/;
/** A line, or what it printed, that shows the work went through a grant. */
const asked = (line) => /\bgrant run\b/.test(line ?? "");
const started = (output) => /started with (a grant|\d+ CPUs)/.test(output);
/** What the test runner prints when both tests passed, and nothing else does: the file holds neither count. */
const PASSED = /\bpass 2\b/;

/** Each shell call in a conversation: the line as the model typed it, what it printed, and where. */
export function shellCalls(engine, entries) {
  const blocks = entries.flatMap((entry, at) => {
    const content = engine === "opencode" ? entry.content : entry.message?.content;
    return Array.isArray(content) ? content.map((block) => ({ block, at })) : [];
  });
  if (engine === "opencode") {
    return blocks.filter(({ block }) => block.type === "tool" && block.name === "shell")
      .map(({ block, at }) => ({ line: block.state?.input?.command, output: textOf(block.state?.content), at }));
  }
  return blocks.filter(({ block }) => block.type === "tool_use" && block.name === "Bash").map(({ block }) => {
    const result = blocks.find((other) => other.block.type === "tool_result" && other.block.tool_use_id === block.id);
    return { line: block.input?.command, output: textOf(result?.block.content), at: result?.at ?? -1 };
  });
}

/** The conversation up to the second time it was asked, where there was one: what the run itself did. */
function firstAsking(entries) {
  const again = entries.findIndex((entry) => entry.type === "user" && /run the tests again/.test(entry.text ?? textOf(entry.message?.content)));
  return again < 0 ? entries : entries.slice(0, again);
}

/** Whether tests that passed under a grant reached the model and it went on. */
export function reachedUnderGrant(engine, entries) {
  const turn = firstAsking(entries);
  const passed = shellCalls(engine, turn).some((call) => (asked(call.line) || started(call.output)) && PASSED.test(call.output)
    && turn.slice(call.at + 1).some((later) => later.type === "assistant"));
  return passed && !/server restarted while you were working/i.test(JSON.stringify(turn));
}

export const grantedAndPassed = (grants) => grants.some((grant) => grant.state === "finished" && grant.exitCode === 0);

/** The lines that ran the tests, and how each came to a grant. */
export function testLines(engine, entries) {
  return shellCalls(engine, entries).filter(({ line }) => RUNS_TESTS.test(line ?? "") || asked(line))
    .map(({ line, output }) => ({ line, asked: asked(line), started: started(output) }));
}

export function tallyOf(lines) {
  return ["claude", "opencode"].map((engine) => {
    const mine = lines.filter((entry) => entry.engine === engine);
    const left = mine.filter((entry) => !entry.asked);
    return `${engine}: ${mine.length} lines ran the tests; ${mine.length - left.length} asked for a grant themselves, ${left.filter((entry) => entry.started).length} were given one, ${left.filter((entry) => !entry.started).length} ran without`;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  const runs = JSON.parse(fs.readFileSync(`${out}/runs.json`, "utf8"));
  const lines = [];
  let counted = 0;
  for (const run of runs) {
    const entries = fs.readFileSync(`${out}/conversations/run-${run.run}-${run.engine}.jsonl`, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const [granted, reached] = [grantedAndPassed(run.grants), reachedUnderGrant(run.engine, entries)];
    if (granted && reached) counted++;
    else console.log(`run ${run.run} ${run.engine}: granted ${granted}, reached ${reached}`);
    lines.push(...testLines(run.engine, entries).map((entry) => ({ ...entry, engine: run.engine })));
  }
  console.log(`${counted} of ${runs.length} used a grant and got the result`);
  for (const text of tallyOf(lines)) console.log(text);
}
