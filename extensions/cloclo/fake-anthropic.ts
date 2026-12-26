/** Shared by the tests that run cloclo in a real pi session against a fake Anthropic. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSessionFromServices,
  createAgentSessionServices,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

/** Gives the test file its own agent folder and API key. Returns the folder's path, set once tests run. */
export function useAgentDir(): { readonly path: string } {
  const previous = process.env["PI_CODING_AGENT_DIR"];
  const agentDir = { path: "" };
  before(async () => {
    agentDir.path = await mkdtemp(join(tmpdir(), "cloclo-"));
    process.env["PI_CODING_AGENT_DIR"] = agentDir.path;
    process.env["ANTHROPIC_API_KEY"] = "sk-ant-api-test";
  });
  after(async () => {
    mock.restoreAll();
    delete process.env["ANTHROPIC_API_KEY"];
    if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = previous;
    await rm(agentDir.path, { recursive: true, force: true });
  });
  return agentDir;
}

/** The request fields the tests look at. */
interface SentRequest {
  model: string;
  speed?: string;
  max_tokens?: number;
  tools?: { type?: string }[];
  tool_choice?: unknown;
  messages: { content: string | { type: string; source?: { data: string } }[] }[];
}

/** Answers requests to `/v1/messages` and below; everything else is a 404. */
export function mockAnthropic(answer: (body: SentRequest, url: string) => Response): void {
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.includes("/v1/messages")) return new Response("", { status: 404 });
    return answer(await request.json(), request.url);
  });
}

export const badRequest = (message: string) =>
  Response.json({ type: "error", error: { type: "invalid_request_error", message } }, { status: 400 });

interface Block {
  start: { type: string; [field: string]: unknown };
  delta?: { type: string; [field: string]: unknown };
}

export const textBlock = (text: string): Block => ({
  start: { type: "text", text: "" },
  delta: { type: "text_delta", text },
});

export const toolCall = (id: string, name: string, input: unknown): Block => ({
  start: { type: "tool_use", id, name, input: {} },
  delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
});

/** A streamed reply, short enough that pi does not shrink the next request. */
export function streamedReply(
  model: unknown,
  blocks: readonly Block[],
  { speed, stopReason = "end_turn" }: { speed?: string; stopReason?: string } = {},
): Response {
  const usage = { input_tokens: 1_000, output_tokens: 1_000, speed };
  const stop_reason = blocks.some(({ start }) => start.type === "tool_use") ? "tool_use" : stopReason;
  const message = { id: crypto.randomUUID(), type: "message", role: "assistant", model, content: [], usage };
  const events = [
    { type: "message_start", message },
    ...blocks.flatMap(({ start, delta }, index) => [
      { type: "content_block_start", index, content_block: start },
      ...(delta ? [{ type: "content_block_delta", index, delta }] : []),
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 1_000 } },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/**
 * Starts a session on Opus 5.5 with cloclo loaded the way pi loads it.
 * Message threads are off, so each request carries the whole conversation.
 */
export async function startSession(
  agentDir: string,
): Promise<{ session: AgentSession; model: (id: string) => Model<Api> }> {
  const services = await createAgentSessionServices({
    cwd: agentDir,
    agentDir,
    resourceLoaderOptions: { additionalExtensionPaths: [import.meta.dirname] },
  });
  const model = (id: string) => {
    const found = services.modelRuntime.getModel("anthropic", id) ?? assert.fail(`no ${id}`);
    return { ...found, compat: { ...found.compat, supportsMessageThreads: false } };
  };
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(agentDir),
    model: model("claude-opus-5-5"),
  });
  await session.bindExtensions({ onError: ({ error }) => assert.fail(error) });
  return { session, model };
}
