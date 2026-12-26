import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import type { Model } from "@earendil-works/pi-ai";
import { createAgentSessionServices, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fetchModelList, missingModels, parseModelList } from "./user-models.ts";

const PROXY = "http://proxy.test/anthropic";
const signal = new AbortController().signal;

function catalogModel(id: string, compat: Model<"anthropic-messages">["compat"]): Model<"anthropic-messages"> {
  return {
    id,
    name: id,
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    contextWindow: 200_000,
    maxTokens: 64_000,
    compat,
  };
}

function listed(id: string, line: string | null) {
  const supported = { supported: true };
  return {
    id,
    display_name: `Claude ${id}`,
    line,
    max_input_tokens: 1_000_000,
    max_tokens: 128_000,
    capabilities: {
      image_input: supported,
      effort: { xhigh: supported, max: supported },
      thinking: { supported: true, types: { adaptive: supported, disabled: { supported: false } } },
    },
  };
}

afterEach(() => mock.restoreAll());

describe("missingModels", () => {
  const sonnet = catalogModel("sonnet-1", { supportsTemperature: false });
  const opus = catalogModel("opus-1", {
    supportsMidConvoEffort: true,
    allowedFallbackModels: [{ provider: "anthropic", model: "sonnet-1", cost: sonnet.cost }],
  });

  it("combines the listed facts with the next older catalog model", () => {
    const list = [
      listed("opus-2", "opus"),
      listed("mythos-1", "mythos"),
      listed("sonnet-1", "sonnet"),
      listed("opus-1", "opus"),
      listed("too-old", "opus"),
    ];

    const [first, second, ...rest] = missingModels([opus, sonnet], list);

    assert.deepEqual(first, {
      ...opus,
      id: "opus-2",
      name: "Claude opus-2",
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
      compat: { supportsMidConvoEffort: true, forceAdaptiveThinking: true, allowedFallbackModels: undefined },
    });
    // No catalog model of its line: the next older model of any line.
    assert.equal(second?.id, "mythos-1");
    assert.equal(second?.compat?.supportsTemperature, false);
    assert.deepEqual(rest, []);
  });

  it("takes limits reported as null from the older model", () => {
    const entry = { ...listed("new-1", null), max_input_tokens: null, max_tokens: null };

    const [added] = missingModels([opus], [entry, listed("opus-1", "opus")]);

    assert.equal(added?.contextWindow, opus.contextWindow);
    assert.equal(added?.maxTokens, opus.maxTokens);
  });
});

describe("parseModelList", () => {
  it("drops entries without capabilities", () => {
    const entry = listed("opus-1", "opus");
    assert.deepEqual(parseModelList({ data: [entry, { id: "bare" }] }), [entry]);
  });

  it("rejects a body that is not a list", () => {
    assert.throws(() => parseModelList({ models: [] }), /Invalid Anthropic model list/);
  });
});

describe("fetchModelList", () => {
  for (const [key, header, value] of [
    ["sk-ant-api-test", "x-api-key", "sk-ant-api-test"],
    ["sk-ant-oat-test", "authorization", "Bearer sk-ant-oat-test"],
  ] as const) {
    it(`sends ${key} as ${header}`, async () => {
      const fetch = mock.method(globalThis, "fetch", async () => Response.json({ data: [] }));
      await fetchModelList({ type: "api_key", key }, PROXY, signal);
      const [url, init] = fetch.mock.calls[0]?.arguments ?? [];
      assert.equal(url, `${PROXY}/v1/models?limit=1000`);
      assert.equal(new Headers(init?.headers).get(header), value);
    });
  }

  it("is empty without a model list and throws on a transient error", async () => {
    let status = 404;
    mock.method(globalThis, "fetch", async () => new Response("", { status }));
    assert.deepEqual(await fetchModelList({ type: "api_key", key: "k" }, PROXY, signal), []);
    status = 529;
    await assert.rejects(fetchModelList({ type: "api_key", key: "k" }, PROXY, signal), /529/);
  });
});

describe("extension", () => {
  const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
  let agentDir: string;

  before(() => {
    process.env["ANTHROPIC_API_KEY"] = "sk-ant-api-test";
  });
  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "cloclo-"));
    process.env["PI_CODING_AGENT_DIR"] = agentDir;
  });
  afterEach(() => rm(agentDir, { recursive: true, force: true }));
  after(() => {
    delete process.env["ANTHROPIC_API_KEY"];
    if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
  });

  /** Starts pi's services with cloclo loaded the way pi loads it. */
  async function startPi(): Promise<ModelRuntime> {
    const services = await createAgentSessionServices({
      cwd: agentDir,
      agentDir,
      resourceLoaderOptions: { additionalExtensionPaths: [import.meta.dirname] },
    });
    assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
    assert.deepEqual(services.diagnostics, []);
    return services.modelRuntime;
  }

  function mockNetwork(modelListStatus = 200): void {
    mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/v1/models")) return new Response("", { status: 404 });
      const data = [listed("claude-new-9", "opus"), listed("claude-opus-5", "opus")];
      return modelListStatus === 200 ? Response.json({ data }) : new Response("", { status: modelListStatus });
    });
  }

  it("adds the missing model, keeps it offline, with a rejected key and after a failed refresh", async () => {
    mockNetwork();
    const first = await startPi();
    const before = first.getModels("anthropic").map(({ id }) => id);
    assert.ok(before.length > 0 && !before.includes("claude-new-9"));

    const { errors } = await first.refresh({ allowNetwork: true, providers: ["anthropic"] });
    assert.deepEqual([...errors], []);
    assert.deepEqual(
      first.getModels("anthropic").map(({ id }) => id),
      [...before, "claude-new-9"],
    );

    const second = await startPi();
    assert.ok(second.getModel("anthropic", "claude-new-9"));

    mockNetwork(401);
    const rejected = await second.refresh({ allowNetwork: true, providers: ["anthropic"] });
    assert.deepEqual([...rejected.errors], []);
    assert.ok(second.getModel("anthropic", "claude-new-9"));
    assert.ok((await startPi()).getModel("anthropic", "claude-new-9"));

    mockNetwork(529);
    const failed = await second.refresh({ allowNetwork: true, providers: ["anthropic"] });
    assert.match(String(failed.errors.get("anthropic")), /529/);
    assert.ok(second.getModel("anthropic", "claude-new-9"));
  });

  // Checked without waiting for a refresh, which pi can cancel.
  it("registers saved models with models.json settings and another extension's proxy address", async () => {
    const data = [listed("claude-new-9", "opus"), listed("claude-opus-5", "opus")];
    await writeFile(join(agentDir, "cloclo-models.json"), JSON.stringify({ data }));
    const handwritten = { id: "claude-mine", name: "Mine", api: "anthropic-messages" };
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          anthropic: {
            compat: { supportsMessageThreads: false },
            models: [handwritten],
            modelOverrides: { "claude-new-9": { cost: { input: 7 } } },
          },
        },
      }),
    );
    const runtime = await startPi();
    runtime.registerProvider("anthropic", { baseUrl: PROXY });

    assert.equal(runtime.getModel("anthropic", "claude-mine")?.name, "Mine");
    const added = runtime.getModel("anthropic", "claude-new-9");
    assert.equal(added?.cost.input, 7);
    assert.partialDeepStrictEqual(added?.compat, { supportsMessageThreads: false });
    for (const model of runtime.getModels("anthropic")) assert.equal(model.baseUrl, PROXY, model.id);
  });

  it("ignores an unreadable saved list", async () => {
    mockNetwork();
    const path = join(agentDir, "cloclo-models.json");
    await writeFile(path, "{");
    const runtime = await startPi();
    assert.ok(runtime.getModels("anthropic").length > 0);
    await runtime.refresh({ allowNetwork: true, providers: ["anthropic"] });
    assert.equal(parseModelList(JSON.parse(await readFile(path, "utf8"))).length, 2);
  });
});
