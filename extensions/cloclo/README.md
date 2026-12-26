# cloclo Extension

Adds the Anthropic models your key or login can use but pi does not know, such as limited-access ones, so you do not have to write them in `models.json`.
Also adds `/fast`, a switch for Anthropic's fast mode, and shows your Claude plan's usage in the footer.

Requires pi 1.11.0 or later.

## Installation

Add the directory to `extensions` in `~/.pi/agent/settings.json`:

```json
{
  "extensions": ["~/src/github.com/spnngl/pi-ext/extensions/cloclo"]
}
```

## Behaviour

-   pi asks Anthropic for the list when it starts interactively or in RPC mode, and when you open `/model`.
-   The list is saved in `~/.pi/agent/cloclo-models.json`, so `pi -p` and `pi --offline` know the models too.
-   `pi update --models` does not load extensions, so it does not update this list.
-   Models pi already knows, and those in your `models.json`, stay as they are.
-   Refreshing Anthropic's models, pi's own catalog included, needs a working login. With an expired one, log in again; saved models stay until then.

Name, limits, image input and thinking levels come from Anthropic. The rest is copied from the next older model pi knows, preferably of the same line.
That includes your `modelOverrides` for the older model, such as `compat` settings: override the new model too if they do not suit it.

## Fast mode

`/fast` turns [fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode) on or off for the current model:
up to 2.5 times faster output for twice the price. The footer shows `fast` while it applies.

-   Before turning on, it asks Anthropic with a one-token request. If your organization or the model does not have fast mode, it stays off and shows the reason.
-   Other models keep their normal speed.
-   It is off each time pi starts, and compaction always runs at normal speed.
-   Switching it mid-session resends the conversation uncached once, since the two speeds do not share a cache.
-   pi shows the doubled price for replies Anthropic served fast. Mythos 5.2 still shows 0 until you set its price, as below.

## Plan usage

With a Claude login, the footer shows how much of your 5-hour and 7-day limits is used and when each resets, such as `5h 65% ↻ 23:00 · 7d 15% ↻ Thu 12:00`.

-   It appears after the first reply and updates with each one, so it does not see what other apps use until then.
-   It is hidden while a model of another provider is selected, and when Anthropic does not report these limits.

## Prices and refusal fallbacks

Anthropic reports neither, so added models cost 0 and have no fallback. Set them in `~/.pi/agent/models.json`:

```json
{
  "providers": {
    "anthropic": {
      "modelOverrides": {
        "claude-mythos-5-2": {
          "compat": {
            "allowedFallbackModels": [
              {
                "provider": "anthropic",
                "model": "claude-opus-5",
                "cost": { "input": 5, "output": 25, "cacheRead": 0.5, "cacheWrite": 6.25 }
              }
            ]
          }
        }
      }
    }
  }
}
```

The model's own price goes in a `cost` object next to `compat`.
