/** `/fast`: asks Anthropic for faster output at a higher price, off at every start. */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

const TIMEOUT_MS = 15_000;

/** Fast price over standard price, the same for every fast model and token kind. */
const PRICE_FACTOR = 2;

const RequestPayload = Type.Object({});
const FastMessageStart = Type.Object({
  type: Type.Literal("message_start"),
  message: Type.Object({ id: Type.String(), usage: Type.Object({ speed: Type.Literal("fast") }) }),
});

const withFastSpeed = (payload: unknown) =>
  Value.Check(RequestPayload, payload) ? { ...payload, speed: "fast" } : undefined;

/** Why the model cannot run fast, or undefined when it can. Asks with a one-token request, free when refused. */
async function fastModeRefusal(model: Model<Api>, ctx: ExtensionContext): Promise<string | undefined> {
  const { stopReason, errorMessage = "unknown error" } = await ctx.modelRegistry.complete(
    model,
    { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
    { maxTokens: 1, maxRetries: 0, timeoutMs: TIMEOUT_MS, onPayload: withFastSpeed },
  );
  if (stopReason !== "error" && stopReason !== "aborted") return undefined;
  return /"message":"([^"]+)"/.exec(errorMessage)?.[1] ?? errorMessage;
}

/** Registers `/fast` and prices the replies Anthropic served fast. */
export function registerFastMode(pi: ExtensionAPI): void {
  /** The Anthropic model fast mode is on for. */
  let fastModelId: string | undefined;
  let fastResponseId: string | undefined;

  const applies = ({ model }: ExtensionContext) => model?.provider === "anthropic" && model.id === fastModelId;
  const showStatus = (ctx: ExtensionContext) => ctx.ui.setStatus("cloclo-fast", applies(ctx) ? "fast" : undefined);

  pi.registerCommand("fast", {
    description: "Toggle Anthropic fast mode for this model (twice the price)",
    handler: async (_args, ctx) => {
      const { model } = ctx;
      if (applies(ctx)) {
        fastModelId = undefined;
        ctx.ui.notify("Fast mode is off", "info");
      } else if (model?.provider !== "anthropic") {
        ctx.ui.notify("Fast mode needs an Anthropic model", "warning");
      } else {
        const refusal = await fastModeRefusal(model, ctx);
        if (refusal === undefined) fastModelId = model.id;
        ctx.ui.notify(
          refusal === undefined
            ? `Fast mode is on for ${model.name}, at twice the price`
            : `Fast mode stays off for ${model.name}: ${refusal}`,
          refusal === undefined ? "info" : "warning",
        );
      }
      showStatus(ctx);
    },
  });
  pi.on("model_select", (_event, ctx) => showStatus(ctx));
  pi.on("before_provider_request", ({ payload }, ctx) => (applies(ctx) ? withFastSpeed(payload) : undefined));

  // Priced from the reply, since a refusal fallback can run at standard speed.
  pi.on("provider_stream_event", ({ data }) => {
    if (Value.Check(FastMessageStart, data)) fastResponseId = data.message.id;
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || !message.responseId || message.responseId !== fastResponseId) return;
    const { cost } = message.usage;
    return {
      message: {
        ...message,
        usage: {
          ...message.usage,
          cost: {
            ...cost,
            input: cost.input * PRICE_FACTOR,
            output: cost.output * PRICE_FACTOR,
            cacheRead: cost.cacheRead * PRICE_FACTOR,
            cacheWrite: cost.cacheWrite * PRICE_FACTOR,
            total: cost.total * PRICE_FACTOR,
          },
        },
      },
    };
  });
}
