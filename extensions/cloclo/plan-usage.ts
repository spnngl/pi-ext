/** Shows in the footer how much of your Claude plan's limits is used, from the headers of each reply. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "cloclo-usage";

const WINDOWS: readonly { name: string; resetFormat: Intl.DateTimeFormatOptions }[] = [
  { name: "5h", resetFormat: { hour: "2-digit", minute: "2-digit" } },
  { name: "7d", resetFormat: { weekday: "short", hour: "2-digit", minute: "2-digit" } },
];

/** Such as `5h 65% ↻ 23:00 · 7d 15% ↻ Thu 12:00`, or undefined when the reply reports no plan limits. */
export function planUsage(headers: Readonly<Record<string, string>>): string | undefined {
  const parts = WINDOWS.flatMap(({ name, resetFormat }) => {
    const used = Number(headers[`anthropic-ratelimit-unified-${name}-utilization`] || NaN);
    const reset = Number(headers[`anthropic-ratelimit-unified-${name}-reset`] || NaN);
    if (Number.isNaN(used) || Number.isNaN(reset)) return [];
    const resetTime = new Date(reset * 1000).toLocaleString("en-GB", resetFormat).replace(",", "");
    return [`${name} ${Math.round(used * 100)}% ↻ ${resetTime}`];
  });
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Updates the footer after each Anthropic reply, and hides it on other providers' models. */
export function registerPlanUsage(pi: ExtensionAPI): void {
  let latest: string | undefined;

  pi.on("after_provider_response", ({ headers }, ctx) => {
    const usage = planUsage(headers);
    // Some error replies carry no limits: keep the last known ones.
    if (usage === undefined) return;
    latest = usage;
    ctx.ui.setStatus(STATUS_KEY, latest);
  });
  pi.on("model_select", ({ model }, ctx) =>
    ctx.ui.setStatus(STATUS_KEY, model.provider === "anthropic" ? latest : undefined),
  );
}
