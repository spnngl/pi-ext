/** Adds the Anthropic models your key can use but pi does not know, and Claude features pi lacks. See AGENTS.md for the design. */

import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir, ModelRuntime, type ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { registerFastMode } from "./fast-mode.ts";
import { registerPlanUsage } from "./plan-usage.ts";
import { registerReadPdf } from "./read-pdf.ts";
import { fetchModelList, type ListedModel, missingModels, parseModelList } from "./user-models.ts";
import { registerWebTools } from "./web.ts";

const PROVIDER = "anthropic";

/** The last saved list; empty when there is none or it is unreadable, since the next refresh rewrites it. */
async function readSavedList(path: string): Promise<ListedModel[]> {
  try {
    return parseModelList(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return [];
  }
}

/** Replaces the file in one step, so another pi never reads half a list. */
async function saveList(path: string, data: readonly ListedModel[]): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ data }));
  await rename(temporary, path);
}

export default async function cloclo(pi: ExtensionAPI): Promise<void> {
  registerFastMode(pi);
  registerPlanUsage(pi);
  registerReadPdf(pi);
  registerWebTools(pi);

  const savedListPath = join(getAgentDir(), "cloclo-models.json");
  const own = await ModelRuntime.create({ refreshOnCreate: false });

  /** Everything pi knows, models.json included, plus the missing models: pi replaces its list with this one. */
  async function allModels(listed: readonly ListedModel[], signal?: AbortSignal): Promise<ProviderModelConfig[]> {
    // Reads back the catalog pi saved.
    await own.refresh({ allowNetwork: false, providers: [PROVIDER], signal });
    const catalog = own.getProvider(PROVIDER)?.getAllModels?.() ?? [];
    // Without a baseUrl, pi applies the one another extension registered, such as a proxy.
    return [...catalog, ...missingModels(catalog, listed)].map((model) => ({ ...model, baseUrl: undefined }));
  }

  pi.registerProvider(PROVIDER, {
    // pi can cancel its startup refresh, so `--model` relies on this list.
    models: await allModels(await readSavedList(savedListPath)),
    async refreshModels({ allowNetwork, baseUrl, credential, signal }) {
      const listed = allowNetwork
        ? await fetchModelList(credential, baseUrl ?? "https://api.anthropic.com", signal)
        : undefined;
      if (!listed) return allModels(await readSavedList(savedListPath), signal);
      await saveList(savedListPath, listed);
      return allModels(listed, signal);
    },
  });
}
