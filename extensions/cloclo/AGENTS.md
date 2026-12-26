# cloclo Extension

`user-models.ts` mirrors `packages/ai/src/providers/anthropic-user-models.ts` on the `feat/anthropic-user-models` branch of `spnngl/pi`: carry fixes over to both.
Once upstream pi ships that feature, delete this extension.

## Reasons behind the design

-   **Register a config, not a native provider.** A native registration deletes the config another extension registered, such as billion-context's `baseUrl`, and traffic would silently skip that
    proxy.
-   **Return pi's whole list, without `baseUrl`.** The list from `refreshModels` replaces pi's, `models.json` models included, and a model's own `baseUrl` would win over the proxy's.
-   **Pass `models` as well as `refreshModels`.** Each `registerProvider` starts a refresh nobody awaits, which can cancel the one pi awaits at startup. With `refreshModels` alone, saved models were
    missing in about 1 startup in 8.
-   **Model discovery only.** Making pi's requests look like Claude Code's, as `pi-claude-max` does to change how Anthropic bills them, stays out of scope.
