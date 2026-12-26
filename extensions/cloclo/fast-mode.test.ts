import assert from "node:assert/strict";
import { it } from "node:test";
import { badRequest, mockAnthropic, startSession, streamedReply, textBlock, useAgentDir } from "./fake-anthropic.ts";

const agentDir = useAgentDir();

it("/fast asks Anthropic first, then prices what it served fast", async () => {
  const sent: unknown[] = [];
  let enabled = false;
  let served = "standard";
  mockAnthropic(({ model, speed, max_tokens }) => {
    sent.push([model, speed, max_tokens === 1 ? "check" : "prompt"]);
    if (speed === "fast" && !enabled) return badRequest("Fast mode is not enabled for your organization.");
    return streamedReply(model, [textBlock("ok")], { speed: served });
  });
  const { session, model } = await startSession(agentDir.path);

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
