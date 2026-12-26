# cloclo Extension

Adds the Anthropic models your key or login can use but pi does not know, such as limited-access ones, so you do not have to write them in `models.json`.
Also adds `/fast`, a switch for Anthropic's fast mode, shows your Claude plan's usage in the footer, and adds tools to read PDFs, search the web and fetch web pages.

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
-   Refreshing Anthropic's models, pi's own catalog included, needs a working login. With an expired or rejected one, log in again; saved models stay until then.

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

## PDFs

Ask about a PDF by its path. Claude reads it with the `read_pdf` tool and sees both its text and its pages, so charts and scans work too.

-   Each PDF is first checked with Anthropic's free token count. A password-protected, damaged or too long one is refused with the reason.
-   The limits are 20 MB per file, 600 pages for all PDFs together, and half of the context that is left.
-   A PDF stays in the conversation, and counts as input tokens, until compaction. Ask Claude to read it again after that.
-   A copy is saved in the session file, so a resumed session still has it even if the file changed.
-   Only Anthropic models see it. Models of other providers only see that a PDF was attached.

## Web search and fetch

The model can call two tools, both run by Anthropic through a side request to Claude Haiku 5.5:

-   `web_search` returns a summary of what the results say, with their titles and URLs. Anthropic charges $10 per 1,000 searches on top of tokens, and one call makes up to 3.
-   `web_fetch` returns a page's text, not a summary. It only costs tokens. Pages over 2,000 lines or 50 KB are cut, with the full text in a temporary file. PDFs are saved for `read_pdf`.

Limits:

-   `web_fetch` does not run JavaScript, and cannot reach localhost or pages behind a login. It can return a copy that is a few hours old.
-   Both need an Anthropic login, also when a model of another provider calls them.
-   pi's cost includes the side requests and the price of searches.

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
