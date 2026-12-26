/** Anthropic's per-key model list (`GET /v1/models`) and the pi models derived from it. */

import type { AnyModel, Credential, Model } from "@earendil-works/pi-ai";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const TIMEOUT_MS = 15_000;

const REJECTED_KEY_STATUSES: ReadonlySet<number> = new Set([401, 403]);

/** Statuses that mean the address has no model list, unlike a failure worth retrying. */
const NO_MODEL_LIST_STATUSES: ReadonlySet<number> = new Set([400, 404, 405, 501]);

const Nullable = <T extends Type.TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const Capability = Type.Object({ supported: Type.Boolean() });
const ListedModel = Type.Object({
  id: Type.String(),
  display_name: Type.String(),
  line: Nullable(Type.String()),
  max_input_tokens: Nullable(Type.Integer()),
  max_tokens: Nullable(Type.Integer()),
  capabilities: Type.Object({
    image_input: Capability,
    effort: Type.Object({ xhigh: Nullable(Capability), max: Capability }),
    thinking: Type.Object({
      supported: Type.Boolean(),
      types: Type.Object({ adaptive: Capability, disabled: Capability }),
    }),
  }),
});
const ModelList = Type.Object({ data: Type.Array(Type.Unknown()) });

/** A model as Anthropic lists it, newest first. */
export type ListedModel = Static<typeof ListedModel>;

/**
 * Read a `/v1/models` body, dropping entries without Anthropic's capabilities (a proxy may list some).
 * @throws when the body is not a model list.
 */
export function parseModelList(body: unknown): ListedModel[] {
  if (!Value.Check(ModelList, body)) throw new Error("Invalid Anthropic model list");
  return body.data.filter((entry) => Value.Check(ListedModel, entry));
}

/**
 * List the models the credential can use: empty when the address has no model list, undefined without a
 * key Anthropic accepts.
 * @throws on failures worth retrying, such as 429 or 5xx.
 */
export async function fetchModelList(
  credential: Credential | undefined,
  baseUrl: string,
  signal: AbortSignal,
): Promise<ListedModel[] | undefined> {
  const key = credential?.type === "oauth" ? credential.access : credential?.key;
  if (!key) return undefined;
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/models?limit=1000`, {
    headers: {
      accept: "application/json",
      "anthropic-version": "2023-06-01",
      ...(key.includes("sk-ant-oat") ? { authorization: `Bearer ${key}` } : { "x-api-key": key }),
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  if (REJECTED_KEY_STATUSES.has(response.status)) return undefined;
  if (NO_MODEL_LIST_STATUSES.has(response.status)) return [];
  if (!response.ok) throw new Error(`Anthropic model list request failed: ${response.status}`);
  return parseModelList(await response.json());
}

const isAnthropicChat = (model: AnyModel): model is Model<"anthropic-messages"> =>
  (model.type === undefined || model.type === "chat") && model.api === "anthropic-messages";

/**
 * Build the listed models the catalog lacks. What Anthropic does not report comes from the next older
 * catalog model, of the same line if there is one; without an older one the model is skipped.
 * Prices are 0 and refusal fallbacks unset, since neither can be derived.
 */
export function missingModels(
  catalog: readonly AnyModel[],
  listed: readonly ListedModel[],
): Model<"anthropic-messages">[] {
  const known = new Map(catalog.filter(isAnthropicChat).map((model) => [model.id, model]));
  return listed.flatMap((entry, index) => {
    if (known.has(entry.id)) return [];
    const older = listed.slice(index + 1).filter(({ id }) => known.has(id));
    const template = known.get((older.find(({ line }) => line === entry.line) ?? older[0])?.id ?? "");
    if (!template) return [];
    const { image_input, effort, thinking } = entry.capabilities;
    return [
      {
        ...template,
        id: entry.id,
        name: entry.display_name,
        reasoning: thinking.supported,
        input: image_input.supported ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: entry.max_input_tokens ?? template.contextWindow,
        maxTokens: entry.max_tokens ?? template.maxTokens,
        thinkingLevelMap: {
          ...template.thinkingLevelMap,
          off: thinking.types.disabled.supported ? undefined : null,
          xhigh: effort.xhigh?.supported ? "xhigh" : null,
          max: effort.max.supported ? "max" : null,
        },
        compat: {
          ...template.compat,
          forceAdaptiveThinking: thinking.types.adaptive.supported,
          allowedFallbackModels: undefined,
        },
      },
    ];
  });
}
