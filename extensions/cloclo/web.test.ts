import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import {
  badRequest,
  mockAnthropic,
  startSession,
  streamedReply,
  textBlock,
  toolCall,
  useAgentDir,
} from "./fake-anthropic.ts";

const agentDir = useAgentDir();

const fetched = (type: string, data: string) => ({
  start: { type: "web_fetch_tool_result", content: { type: "web_fetch_result", content: { source: { type, data } } } },
});
const failed = (tool: string, error_code: string) => ({
  start: { type: `${tool}_tool_result`, content: { type: `${tool}_tool_result_error`, error_code } },
});

it("web_search and web_fetch return what a Haiku side request found", async () => {
  let call: { name: string; input: unknown } | undefined;
  let sideReply: Parameters<typeof streamedReply>[1] | string = [];
  let stopReason = "end_turn";
  const sideRequests: unknown[] = [];
  mockAnthropic(({ model, tools, tool_choice }) => {
    if (model === "claude-haiku-5-5") {
      sideRequests.push([tools?.map(({ type }) => type), tool_choice]);
      return typeof sideReply === "string" ? badRequest(sideReply) : streamedReply(model, sideReply, { stopReason });
    }
    const next = call ? toolCall(crypto.randomUUID(), call.name, call.input) : textBlock("ok");
    call = undefined;
    return streamedReply(model, [next]);
  });
  const { session } = await startSession(agentDir.path);

  /** Has the model call a tool, and returns the tool's result. */
  const run = async (name: string, input: unknown, reply: typeof sideReply) => {
    call = { name, input };
    sideReply = reply;
    await session.prompt("go");
    const result = session.messages.findLast((message) => message.role === "toolResult");
    if (result?.role !== "toolResult") return assert.fail("no tool result");
    const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    return { text, isError: result.isError, cost: result.usage?.cost.total ?? 0 };
  };
  const search = (reply: typeof sideReply) => run("web_search", { query: "node" }, reply);
  const fetchPage = (reply: typeof sideReply) => run("web_fetch", { url: "https://a.test" }, reply);

  const page = await fetchPage([fetched("text", "# Page"), textBlock("ok")]);
  assert.partialDeepStrictEqual(page, { text: "# Page", isError: false });

  const a = { title: "A", url: "https://a.test", page_age: "8 days ago" };
  const b = { title: "B", url: "https://b.test", page_age: null };
  const results = { start: { type: "web_search_tool_result", content: [a, b] } };
  const found = await search([results, results, textBlock("Node "), textBlock("26")]);
  assert.equal(found.text, "Node 26\n\nSources:\n- A (8 days ago): https://a.test\n- B: https://b.test");
  // Same tokens as the fetch, plus the price of two searches.
  assert.ok(page.cost > 0);
  assert.equal(found.cost.toFixed(6), (page.cost + 0.02).toFixed(6));

  stopReason = "max_tokens";
  const cutOff = await search([results, textBlock("Node 2")]);
  assert.match(cutOff.text, /^Node 2\n\n\[Cut off at the length limit\]\n\nSources:/);
  stopReason = "end_turn";

  assert.deepEqual(sideRequests.slice(0, 2), [
    [["web_fetch_20250910"], { type: "tool", name: "web_fetch" }],
    [["web_search_20250305"], { type: "tool", name: "web_search" }],
  ]);

  const long = Array.from({ length: 3_000 }, (_, line) => `line ${line}`).join("\n");
  const { text: cut } = await fetchPage([fetched("text", long)]);
  assert.match(cut, /^line 0\n[^]*\nline 1999\n\n\[Showing 2000 of 3000 lines\. Full text: /);
  assert.equal(await readFile(/Full text: (.*)\]$/.exec(cut)?.[1] ?? "", "utf8"), long);

  const pdf = await fetchPage([fetched("base64", Buffer.from("%PDF").toString("base64"))]);
  assert.equal(await readFile(/saved to (.*)$/.exec(pdf.text)?.[1] ?? "", "utf8"), "%PDF");

  assert.partialDeepStrictEqual(await fetchPage([failed("web_fetch", "url_not_accessible")]), {
    text: "Anthropic could not fetch https://a.test: url_not_accessible",
    isError: true,
  });
  assert.partialDeepStrictEqual(await fetchPage([failed("web_fetch", "url_not_in_prior_context")]), {
    text: "Anthropic could not fetch https://a.test: not a public address",
    isError: true,
  });
  assert.partialDeepStrictEqual(await fetchPage([fetched("text", "")]), {
    text: "https://a.test returned no text; it may need JavaScript",
    isError: true,
  });
  assert.partialDeepStrictEqual(await search([failed("web_search", "max_uses_exceeded"), textBlock("Sorry")]), {
    text: "Web search failed: max_uses_exceeded",
    isError: true,
  });
  const disabled = await search("Web search is not enabled for this organization.");
  assert.ok(disabled.isError);
  assert.match(disabled.text, /Web search is not enabled/);
  session.dispose();
});
