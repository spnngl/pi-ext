# cloclo Extension

`user-models.ts` mirrors `packages/ai/src/providers/anthropic-user-models.ts` on the `feat/anthropic-user-models` branch of `spnngl/pi`: carry fixes over to both.
One difference: only cloclo keeps the last list when Anthropic rejects the key.
Once upstream pi ships that feature, delete `user-models.ts` and the provider registration in `index.ts`; the rest is not part of it.

## Reasons behind the design

-   **Register a config, not a native provider.** A native registration deletes the config another extension registered, such as billion-context's `baseUrl`, and traffic would silently skip that
    proxy.
-   **Return pi's whole list, without `baseUrl`.** The list from `refreshModels` replaces pi's, `models.json` models included, and a model's own `baseUrl` would win over the proxy's.
-   **Pass `models` as well as `refreshModels`.** Each `registerProvider` starts a refresh nobody awaits, which can cancel the one pi awaits at startup. With `refreshModels` alone, saved models were
    missing in about 1 startup in 8.
-   **Detect fast mode with a real request.** `/v1/models` does not report it, and `count_tokens` accepts `speed: "fast"` even where `/v1/messages` refuses it.
-   **Plan usage relies on undocumented headers.** Anthropic's rate limit docs do not mention `anthropic-ratelimit-unified-*`, so show nothing when they are missing instead of failing.
-   **Keep PDFs in the tool result's `details`, add them per request.** pi's messages hold only text and images, and a PDF posing as an image would break the session on other providers.
-   **Count tokens before accepting a PDF.** Anthropic refuses the whole request over one bad PDF, so a bad one in the session would fail every later request.
-   **Run web tools in a side request.** pi drops the result blocks of tools Anthropic runs, so in the main request the model would lose them after one turn.
-   **Use the 2025 web tool versions.** The 2026 ones filter results with code execution, which failed with `too_many_requests` on a Claude login.
-   **Use Haiku for side requests.** The same search took $0.002 of tokens and 4 s, against $0.075 and 10 s on Opus 5.5. Update `SIDE_MODEL` in `web.ts` when Haiku 5.5 retires.
-   **No request disguise.** Making pi's requests look like Claude Code's, as `pi-claude-max` does to change how Anthropic bills them, stays out of scope.
