import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it, mock } from "node:test";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
let agentDir: string;

before(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "cloclo-pdf-"));
  process.env["PI_CODING_AGENT_DIR"] = agentDir;
  process.env["ANTHROPIC_API_KEY"] = "sk-ant-api-test";
});
after(async () => {
  mock.restoreAll();
  delete process.env["ANTHROPIC_API_KEY"];
  if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
  else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

/** A streamed reply that calls `read_pdf` once per path, or says ok without any. */
function reply(model: unknown, paths: readonly string[]): Response {
  const usage = { input_tokens: 1_000, output_tokens: 10 };
  const blocks = paths.length
    ? paths.map((path) => ({
        start: { type: "tool_use", id: `toolu_${path.replace(".pdf", "")}`, name: "read_pdf", input: {} },
        delta: { type: "input_json_delta", partial_json: JSON.stringify({ path }) },
      }))
    : [{ start: { type: "text", text: "" }, delta: { type: "text_delta", text: "ok" } }];
  const events = [
    {
      type: "message_start",
      message: { id: crypto.randomUUID(), type: "message", role: "assistant", model, content: [], usage },
    },
    ...blocks.flatMap(({ start, delta }, index) => [
      { type: "content_block_start", index, content_block: start },
      { type: "content_block_delta", index, delta },
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason: paths.length ? "tool_use" : "end_turn" }, usage },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const base64 = (text: string) => Buffer.from(text).toString("base64");

it("read_pdf attaches the PDFs Anthropic accepts to every later request", async () => {
  await writeFile(join(agentDir, "a.pdf"), "A");
  await writeFile(join(agentDir, "b.pdf"), "B");
  await writeFile(join(agentDir, "locked.pdf"), "locked");
  await writeFile(join(agentDir, "huge.pdf"), "huge");

  /** The base64 PDFs of each token count, and the tool results of each prompt request. */
  const counted: string[][] = [];
  const sent: unknown[][] = [];
  let paths: string[] = [];
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.includes("/v1/messages")) return new Response("", { status: 404 });
    const { model, messages } = await request.json();
    if (request.url.endsWith("/count_tokens")) {
      const pdfs = messages[0].content.map((block: { source: { data: string } }) => block.source.data);
      counted.push(pdfs);
      if (pdfs.includes(base64("locked"))) {
        const error = { type: "invalid_request_error", message: "The PDF specified is password protected." };
        return Response.json({ type: "error", error }, { status: 400 });
      }
      return Response.json({ input_tokens: pdfs.includes(base64("huge")) ? 900_000 : pdfs.length * 100 });
    }
    sent.push(
      messages.flatMap(({ content }: { content: unknown }) =>
        Array.isArray(content) ? content.filter((block) => block.type === "tool_result") : [],
      ),
    );
    const calls = paths;
    paths = [];
    return reply(model, calls);
  });

  const services = await createAgentSessionServices({
    cwd: agentDir,
    agentDir,
    resourceLoaderOptions: { additionalExtensionPaths: [import.meta.dirname] },
  });
  // Without threads, each request carries the whole conversation.
  const found = services.modelRuntime.getModel("anthropic", "claude-opus-5-5") ?? assert.fail("no model");
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(agentDir),
    model: { ...found, compat: { ...found.compat, supportsMessageThreads: false } },
  });
  await session.bindExtensions({ onError: ({ error }) => assert.fail(error) });

  const attached = (name: string, text: string) => ({
    type: "tool_result",
    tool_use_id: `toolu_${name}`,
    content: [
      { type: "text", text: `${name}.pdf is attached (100 tokens).` },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64(text) } },
    ],
  });
  const both = [attached("a", "A"), attached("b", "B")];

  paths = ["a.pdf", "b.pdf"];
  await session.prompt("read both");
  assert.deepEqual(counted, [[base64("A")], [base64("A"), base64("B")]]);
  assert.partialDeepStrictEqual(sent.at(-1), both);

  paths = ["locked.pdf", "huge.pdf", "missing.pdf"];
  await session.prompt("read the bad ones");
  const [, , locked, huge, missing] = sent.at(-1) ?? [];
  assert.partialDeepStrictEqual(sent.at(-1)?.slice(0, 2), both);
  assert.partialDeepStrictEqual(locked, { is_error: true, content: "The PDF specified is password protected." });
  assert.match(JSON.stringify(huge), /899800 tokens, over half of the/);
  assert.match(JSON.stringify(missing), /ENOENT/);
  session.dispose();
});
