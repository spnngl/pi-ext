import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
  agentDir = await mkdtemp(join(tmpdir(), "cloclo-fast-"));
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

/** A streamed reply, short enough that pi does not shrink the next request. */
function reply(model: unknown, speed: string): Response {
  const id = crypto.randomUUID();
  const usage = { input_tokens: 1_000, output_tokens: 1_000, speed };
  const events = [
    { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], usage } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1_000 } },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

it("/fast asks Anthropic first, then prices what it served fast", async () => {
  const sent: unknown[] = [];
  let enabled = false;
  let served = "standard";
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.includes("/v1/messages")) return new Response("", { status: 404 });
    const { model, speed, max_tokens } = await request.json();
    sent.push([model, speed, max_tokens === 1 ? "check" : "prompt"]);
    if (speed === "fast" && !enabled) {
      const error = { type: "invalid_request_error", message: "Fast mode is not enabled for your organization." };
      return Response.json({ type: "error", error }, { status: 400 });
    }
    return reply(model, served);
  });
  const services = await createAgentSessionServices({
    cwd: agentDir,
    agentDir,
    resourceLoaderOptions: { additionalExtensionPaths: [import.meta.dirname] },
  });
  const model = (id: string) => services.modelRuntime.getModel("anthropic", id) ?? assert.fail(`no ${id}`);
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(agentDir),
    model: model("claude-opus-5-5"),
    noTools: "all",
  });
  await session.bindExtensions({ onError: ({ error }) => assert.fail(error) });

  /** The requests a prompt or command sends, and the cost of the last reply. */
  const run = async (text: string) => {
    sent.length = 0;
    await session.prompt(text);
    const last = session.messages.at(-1);
    return { requests: [...sent], cost: last?.role === "assistant" ? last.usage.cost.total : 0 };
  };
  const check = ["claude-opus-5-5", "fast", "check"];
  const fast = ["claude-opus-5-5", "fast", "prompt"];
  const standard = ["claude-opus-5-5", undefined, "prompt"];

  assert.deepEqual((await run("/fast")).requests, [check]);
  const { requests, cost } = await run("refused, so still standard");
  assert.deepEqual(requests, [standard]);
  assert.ok(cost > 0);

  enabled = true;
  assert.deepEqual((await run("/fast")).requests, [check]);
  served = "fast";
  assert.deepEqual(await run("fast"), { requests: [fast], cost: cost * 2 });
  served = "standard";
  assert.deepEqual(await run("asked fast, served standard"), { requests: [fast], cost });

  await session.setModel(model("claude-opus-5"));
  assert.deepEqual((await run("other model")).requests, [["claude-opus-5", undefined, "prompt"]]);

  await session.setModel(model("claude-opus-5-5"));
  assert.deepEqual((await run("/fast")).requests, []);
  assert.deepEqual((await run("off again")).requests, [standard]);
  session.dispose();
});
