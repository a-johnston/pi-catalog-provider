# pi-catalog-provider

A [pi](https://pi.dev) extension that fills a provider's model list from an OpenAI-compatible server's `GET /models` using [OpenRouter's extension fields](https://openrouter.ai/docs/api-reference/models/get-models), such as [llm-launcher](https://github.com/a-johnston/llm-launcher)'s `--bridge` mode. Additionally supports vLLM- and llama.cpp-style lists.

## Install

```sh
pi install https://github.com/a-johnston/llm-launcher.git
```

Then add configuration to `~/.pi/agent/catalog-providers.json`, or wherever `$PI_CODING_AGENT_DIR` is set to:
```json
{
  "providers": {
    "llm-launcher": {
      "baseUrl": "http://127.0.0.1:8090/v1",
      "apiKey": "exampleKey",
      "maxTokens": 32768,
      "compat": {
        "sendSessionAffinityHeaders": true,
        "sessionAffinityFormat": "openrouter"
      }
    }
  }
}
```

Finally, run `/reload` or restart pi.

## Configuration options

| Setting | Default | Description |
|---|---|---|
| `baseUrl` | required | The API base prefix for `/models` and `/chat/completions` endpoints. |
| `name` | the ID | Display name in pi. |
| `apiKey` | `"local"` | API key. Can be a literal, `$NAME`, `${NAME}`, or a `!command`. Pi only lists a provider's models when it has a key, so a keyless server needs a placeholder. |
| `headers` | none | Extra request headers, resolved like `apiKey`. |
| `contextWindow` | 128000 | For models whose entry reports no context window token limit. |
| `maxTokens` | 16384 | For models whose entry reports no response token limit. Must be less than `contextWindow`. |
| `timeoutMs` | 3000 | How long to wait for `/models`. |
| `compat` | see below | See the "Compatibility" section of pi's `models-configuration.md`). |
| `models` | none | Corrections by model ID: `name`, `reasoning`, `thinkingLevelMap`, `input`, `contextWindow`, `maxTokens`, `compat`. |

## What is used from /models

| pi model field | `/models` entry field(s) |
|---|---|
| `id`, `name` | `id`, and `name` when present |
| `contextWindow` | `top_provider.context_length`, `context_length`, `max_model_len` (vLLM), `meta.n_ctx` (llama.cpp), `context_window`, or `contextWindow` from the config |
| `maxTokens` | `top_provider.max_completion_tokens`, `per_request_limits.completion_tokens`, or `maxTokens` from the config |
| `input` | `architecture.input_modalities`: `image` adds image input; pi has no other kinds |
| `reasoning`, `thinkingLevelMap` | `reasoning.supported_efforts` and `reasoning.mandatory` (see below); otherwise `supported_parameters` listing `reasoning_effort` or `reasoning` turns thinking on without a level list |
| `cost` | `pricing` (USD per token) converted to pi's USD per million tokens |
| `compat` | Derived from `supported_parameters`: `max_completion_tokens` without `max_tokens` selects that field (otherwise `max_tokens`), and `reasoning` without `reasoning_effort` sends OpenRouter's `reasoning` object (otherwise `reasoning_effort`). `store` and the `developer` role are not sent. |

Entries whose `architecture.output_modalities` lacks `text`, such as image or embedding models, are skipped.

## Development

```sh
npm test
```
