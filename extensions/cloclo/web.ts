/** `web_search` and `web_fetch`: Anthropic's web tools, run in a side request because pi drops their results. */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

/** Runs the side requests, at a small fraction of what a larger model costs for the same results. */
const SIDE_MODEL = "claude-haiku-5-5";
const TIMEOUT_MS = 60_000;
const MAX_ANSWER_TOKENS = 4_000;
const MAX_PAGE_TOKENS = 50_000;

/** What Anthropic charges per search, on top of tokens. */
const SEARCH_PRICE = 0.01;

const RequestPayload = Type.Object({});
const ToolResultStart = <T extends Type.TSchema>(content: T) =>
  Type.Object({ type: Type.Literal("content_block_start"), content_block: Type.Object({ content }) });
const ToolFailure = ToolResultStart(Type.Object({ error_code: Type.String() }));
const SearchResults = ToolResultStart(
  Type.Array(
    Type.Object({
      title: Type.String(),
      url: Type.String(),
      page_age: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    }),
  ),
);
const FetchedPage = ToolResultStart(
  Type.Object({
    content: Type.Object({
      source: Type.Object({ type: Type.Union([Type.Literal("text"), Type.Literal("base64")]), data: Type.String() }),
    }),
  }),
);

interface SideReply {
  answer: string;
  /** The raw stream events, which hold the web tool's results. */
  events: readonly unknown[];
  usage: Usage;
}

/**
 * Has the side model call one of Anthropic's web tools, then answer.
 * @throws when the request fails; a failure of the tool itself is among the events.
 */
async function runWebTool(
  tool: { type: string; name: string; [option: string]: unknown },
  prompt: string,
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
): Promise<SideReply> {
  const model = ctx.modelRegistry.find("anthropic", SIDE_MODEL);
  if (!model) throw new Error(`${tool.name} needs ${SIDE_MODEL}, which pi does not list`);
  const events: unknown[] = [];
  const { content, errorMessage, stopReason, usage } = await ctx.modelRegistry.complete(
    model,
    { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
    {
      maxTokens: MAX_ANSWER_TOKENS,
      timeoutMs: TIMEOUT_MS,
      signal,
      onPayload: (payload) =>
        Value.Check(RequestPayload, payload)
          ? { ...payload, tools: [tool], tool_choice: { type: "tool", name: tool.name } }
          : undefined,
      onProviderStreamEvent: (event) => {
        events.push(event);
      },
    },
  );
  if (stopReason === "error" || stopReason === "aborted") throw new Error(errorMessage ?? `${tool.name} ${stopReason}`);
  const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  return { answer: stopReason === "length" ? `${text}\n\n[Cut off at the length limit]` : text, events, usage };
}

const failureCode = (events: readonly unknown[]) =>
  events.find((event) => Value.Check(ToolFailure, event))?.content_block.content.error_code ?? "no result";

async function saveToTemporaryFile(name: string, data: string, encoding: BufferEncoding): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "cloclo-web-")), name);
  await writeFile(path, data, encoding);
  return path;
}

/** Registers `web_search` and `web_fetch`, which work with any provider's model as long as Anthropic is logged in. */
export function registerWebTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "web_search",
    label: "web search",
    description: "Search the web. Returns a summary of what the results say, then their titles and URLs.",
    promptSnippet: "Search the web",
    parameters: Type.Object({ query: Type.String({ description: "What to search for" }) }),
    async execute(_toolCallId, { query }, signal, _onUpdate, ctx) {
      const { answer, events, usage } = await runWebTool(
        { type: "web_search_20250305", name: "web_search", max_uses: 3 },
        `Search the web for: ${query}\n\nReport what the results say, with exact names, versions and dates. Point out where they disagree.`,
        ctx,
        signal,
      );
      const searches = events.filter((event) => Value.Check(SearchResults, event));
      if (searches.length === 0) throw new Error(`Web search failed: ${failureCode(events)}`);
      const sources = new Map(
        searches.flatMap(({ content_block }) =>
          content_block.content.map(({ title, url, page_age }) => [
            url,
            `- ${title}${page_age ? ` (${page_age})` : ""}: ${url}`,
          ]),
        ),
      );
      const total = usage.cost.total + searches.length * SEARCH_PRICE;
      return {
        content: [{ type: "text", text: `${answer}\n\nSources:\n${[...sources.values()].join("\n") || "none"}` }],
        details: undefined,
        usage: { ...usage, cost: { ...usage.cost, total } },
      };
    },
  });

  pi.registerTool({
    name: "web_fetch",
    label: "web fetch",
    description:
      "Fetch a public web page or PDF by URL and return its text. Does not run JavaScript, and cannot reach localhost or pages behind a login.",
    promptSnippet: "Fetch public web pages as text",
    parameters: Type.Object({ url: Type.String({ description: "Full URL of the page" }) }),
    async execute(_toolCallId, { url }, signal, _onUpdate, ctx) {
      const { events, usage } = await runWebTool(
        { type: "web_fetch_20250910", name: "web_fetch", max_uses: 1, max_content_tokens: MAX_PAGE_TOKENS },
        `Fetch ${url} and reply with only: ok`,
        ctx,
        signal,
      );
      const page = events.find((event) => Value.Check(FetchedPage, event));
      if (!page) {
        const code = failureCode(events);
        // The prompt always holds the URL: Anthropic answers this for localhost.
        const reason = code === "url_not_in_prior_context" ? "not a public address" : code;
        throw new Error(`Anthropic could not fetch ${url}: ${reason}`);
      }
      const { type, data } = page.content_block.content.content.source;
      const respond = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined, usage });

      if (type === "base64") {
        return respond(`This is a PDF, saved to ${await saveToTemporaryFile("page.pdf", data, "base64")}`);
      }
      if (data.trim() === "") throw new Error(`${url} returned no text; it may need JavaScript`);
      const { content, truncated, outputLines, totalLines } = truncateHead(data);
      if (!truncated) return respond(content);
      const path = await saveToTemporaryFile("page.md", data, "utf8");
      return respond(`${content}\n\n[Showing ${outputLines} of ${totalLines} lines. Full text: ${path}]`);
    },
  });
}
