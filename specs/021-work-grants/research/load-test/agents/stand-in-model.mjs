// A model API that costs nothing, to rehearse runs.mjs with the real Claude Code and OpenCode: asked to
// run the tests it calls the shell tool once, and it answers anything else in a word. It speaks just
// enough of the Anthropic messages API and of OpenAI chat completions, both streamed.
import http from "node:http";

let command = "cd shopcart && npm test";
let calls = 0;

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n"));

/** What to answer: the shell tool when the last thing said asks for the tests, a word otherwise. */
function decide(last, toolNames) {
  const shell = toolNames.find((name) => /^(bash|shell)$/i.test(name));
  const answersTool = last?.role === "tool" || (Array.isArray(last?.content) && last.content.some((part) => part.type === "tool_result"));
  // A message sent after a stop quotes the request that was stopped, "run the tests" and all.
  const said = textOf(last?.content);
  if (!answersTool && shell && /run the tests/i.test(said) && !/only the word noted/i.test(said)) {
    return { tool: shell, input: { command, description: "Run the tests" } };
  }
  return { text: answersTool ? "The tests ran." : "noted" };
}

function anthropic(res, body, answer) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", { message: { id: `msg_${++calls}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  if (answer.tool) {
    send("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${calls}`, name: answer.tool, input: {} } });
    send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(answer.input) } });
  } else {
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer.text } });
  }
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: answer.tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", {});
  res.end();
}

function openai(res, body, answer) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const id = `chatcmpl-${++calls}`;
  const send = (choice, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, finish_reason: null, ...choice }], ...extra })}\n\n`);
  if (answer.tool) {
    send({ delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${calls}`, type: "function", function: { name: answer.tool, arguments: JSON.stringify(answer.input) } }] } });
    send({ delta: {}, finish_reason: "tool_calls" });
  } else {
    send({ delta: { role: "assistant", content: answer.text } });
    send({ delta: {}, finish_reason: "stop" }, { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  res.end("data: [DONE]\n\n");
}

/** `appDir`: absolute, since a shell keeps its directory from one turn to the next. `line` replaces the whole command. */
export function startStandIn(appDir, line) {
  command = line ?? `cd '${appDir}' && npm test`;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (req.url.includes("count_tokens")) return json({ input_tokens: 1 });
      if (req.method !== "POST") return json({ data: [] });
      const body = JSON.parse(raw || "{}");
      // Claude Code follows a prompt with a message of role system.
      const last = body.messages?.filter((message) => message.role !== "system").at(-1);
      if (req.url.includes("chat/completions")) {
        const answer = decide(last, (body.tools ?? []).map((tool) => tool.function?.name ?? ""));
        return openai(res, body, answer);
      }
      return anthropic(res, body, decide(last, (body.tools ?? []).map((tool) => tool.name)));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, calls: () => calls })));
}
