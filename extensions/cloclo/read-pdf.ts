/** `read_pdf`: lets Claude see a PDF's text and pages. pi cannot carry PDFs, so they are added to each request. */

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const TOOL_NAME = "read_pdf";
const TIMEOUT_MS = 60_000;

/** Base64 adds a third, which leaves room for the conversation in a 32 MB request. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** What a tool result keeps in the session: the base64 PDF and the tokens it takes. */
const PdfDetails = Type.Object({ pdf: Type.String(), tokens: Type.Number() });
type PdfDetails = Static<typeof PdfDetails>;

const TokenCount = Type.Object({ input_tokens: Type.Number() });
const ApiError = Type.Object({ error: Type.Object({ message: Type.String() }) });
const RequestPayload = Type.Object({ messages: Type.Array(Type.Object({ content: Type.Unknown() })) });
const ToolResult = Type.Object({
  type: Type.Literal("tool_result"),
  tool_use_id: Type.String(),
  content: Type.Union([Type.String(), Type.Array(Type.Unknown())]),
});

const documentBlock = (data: string) => ({
  type: "document",
  source: { type: "base64", media_type: "application/pdf", data },
});

/** The PDFs still in the conversation, by tool call id. */
function pdfsInContext({ sessionManager }: ExtensionContext): Map<string, PdfDetails> {
  const pdfs = new Map<string, PdfDetails>();
  for (const entry of sessionManager.buildContextEntries()) {
    if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
    const { toolName, toolCallId, details } = entry.message;
    if (toolName === TOOL_NAME && Value.Check(PdfDetails, details)) pdfs.set(toolCallId, details);
  }
  return pdfs;
}

/** The payload with each PDF added to the result of the call that read it. */
function withPdfs(payload: unknown, pdfs: ReadonlyMap<string, PdfDetails>): unknown {
  if (pdfs.size === 0 || !Value.Check(RequestPayload, payload)) return undefined;
  const addPdf = (block: unknown): unknown => {
    if (!Value.Check(ToolResult, block)) return block;
    const found = pdfs.get(block.tool_use_id);
    if (!found) return block;
    const content = typeof block.content === "string" ? [{ type: "text", text: block.content }] : block.content;
    return { ...block, content: [...content, documentBlock(found.pdf)] };
  };
  return {
    ...payload,
    messages: payload.messages.map((message) =>
      Array.isArray(message.content) ? { ...message, content: message.content.map(addPdf) } : message,
    ),
  };
}

/**
 * Tokens the PDFs take together, from Anthropic's free token count.
 * @throws with Anthropic's reason when it would refuse them.
 */
async function countTokens(
  pdfs: readonly string[],
  model: Model<Api>,
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
): Promise<number> {
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) throw new Error(auth.error);
  const headers = new Headers({ "content-type": "application/json", "anthropic-version": "2023-06-01" });
  if (auth.apiKey?.includes("sk-ant-oat")) headers.set("authorization", `Bearer ${auth.apiKey}`);
  else if (auth.apiKey) headers.set("x-api-key", auth.apiKey);
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(`${(auth.baseUrl ?? model.baseUrl).replace(/\/+$/, "")}/v1/messages/count_tokens`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: model.id, messages: [{ role: "user", content: pdfs.map(documentBlock) }] }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok && Value.Check(TokenCount, body)) return body.input_tokens;
  throw new Error(
    Value.Check(ApiError, body) ? body.error.message : `Anthropic could not check the PDF: ${response.status}`,
  );
}

/** Registers `read_pdf` and adds the PDFs it read to Anthropic requests. */
export function registerReadPdf(pi: ExtensionAPI): void {
  pi.registerTool({
    name: TOOL_NAME,
    label: "read pdf",
    description: "Read a PDF file: its text, and its pages as images, so charts and scans are visible too.",
    promptSnippet: "Read PDF files",
    promptGuidelines: [`Use ${TOOL_NAME} instead of read for PDF files.`],
    parameters: Type.Object({ path: Type.String({ description: "Path to the PDF (relative or absolute)" }) }),
    // Results nested in another tool's never reach the model as such, so there is nothing to add the PDF to.
    exposure: "model-only",
    // Each check counts the PDFs read before it.
    executionMode: "sequential",
    async execute(toolCallId, { path }, signal, _onUpdate, ctx) {
      const { model } = ctx;
      if (model?.provider !== "anthropic") throw new Error(`${TOOL_NAME} needs an Anthropic model`);

      const file = resolve(ctx.cwd, path.replace(/^~(?=\/)/, homedir()));
      if ((await stat(file)).size > MAX_FILE_BYTES) throw new Error("The PDF is over 20 MB. Split it first.");
      const pdf = await readFile(file, "base64");

      // Checked first: a PDF Anthropic refuses would fail every later request of the session.
      const earlier = [...pdfsInContext(ctx).values()];
      const total = await countTokens([...earlier.map((read) => read.pdf), pdf], model, ctx, signal);
      const tokens = Math.max(0, total - earlier.reduce((sum, read) => sum + read.tokens, 0));
      const free = model.contextWindow - (ctx.getContextUsage()?.tokens ?? 0);
      if (tokens > free / 2) {
        throw new Error(`The PDF takes ${tokens} tokens, over half of the ${free} left in the context. Split it first.`);
      }
      return {
        content: [{ type: "text", text: `${basename(file)} is attached (${tokens} tokens).` }],
        details: { pdf, tokens } satisfies PdfDetails,
      };
    },
  });

  pi.on("before_provider_request", ({ payload }, ctx) =>
    ctx.model?.provider === "anthropic" ? withPdfs(payload, pdfsInContext(ctx)) : undefined,
  );
}
