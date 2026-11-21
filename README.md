# pi-catalog-provider

A [pi](https://pi.dev) extension that fills a provider's model list from an OpenAI-compatible server's `GET /models`. Pi's `models.json` lists models by hand; this reads them from the server at startup and again whenever pi refreshes models, such as when `/model` opens. It works with any server whose model list follows [OpenRouter's fields](https://openrouter.ai/docs/api-reference/models/get-models), such as [llm-launcher](../llm-launcher)'s `--bridge`. It has fallbacks for vLLM- and llama.cpp-style lists. Requests go through pi's own Chat Completions client (`openai-completions`).

## Install

```sh
pi install ~/code/pi-catalog-provider   # loads from this checkout, without copying
cp catalog-providers.example.json ~/.pi/agent/catalog-providers.json
```

Then edit the copy and run `/reload`, or restart pi. Without the file the extension does nothing.

## Configure

`catalog-providers.json` lives in pi's agent directory (`~/.pi/agent`, or `$PI_CODING_AGENT_DIR`). Like pi's own files, it may contain comments. Each key under `providers` is a pi provider ID:

```jsonc
{
  "providers": {
    "llm-launcher": {
      "baseUrl": "http://127.0.0.1:8090/v1",
      "apiKey": "!echo ${CHAT_BRIDGE_API_KEY:-local}",
      "maxTokens": 32768
    }
  }
}
```

| Setting | Default | Meaning |
|---|---|---|
| `baseUrl` | required | The API base, ending where `/models` and `/chat/completions` begin. |
| `name` | the ID | Display name in pi. |
| `apiKey` | `"local"` | Same syntax as pi: a literal, `$NAME` or `${NAME}`, or a leading `!command`. Pi only lists a provider's models when it has a key, so a keyless server needs a placeholder. |
| `headers` | none | Extra request headers, resolved like `apiKey`. |
| `contextWindow`, `maxTokens` | 128000, 16384 | For models whose entry reports no limit. `maxTokens` never exceeds the context window. |
| `timeoutMs` | 3000 | How long to wait for `/models`. |
| `compat` | see below | pi compatibility settings (the Compatibility section of pi's `models-configuration.md`), applied over the derived ones for every model. |
| `models` | none | Corrections by model ID: `name`, `reasoning`, `thinkingLevelMap`, `input`, `contextWindow`, `maxTokens`, `compat`. |

## What it reads

| pi model field | From the `/models` entry |
|---|---|
| `id`, `name` | `id`, and `name` when present |
| `contextWindow` | `top_provider.context_length`, `context_length`, `max_model_len` (vLLM), `meta.n_ctx` (llama.cpp), `context_window`, or `contextWindow` from the config |
| `maxTokens` | `top_provider.max_completion_tokens`, `per_request_limits.completion_tokens`, or `maxTokens` from the config |
| `input` | `architecture.input_modalities`: `image` adds image input; pi has no other kinds |
| `reasoning`, `thinkingLevelMap` | `reasoning.supported_efforts` and `reasoning.mandatory` (see below); otherwise `supported_parameters` listing `reasoning_effort` or `reasoning` turns thinking on without a level list |
| `cost` | `pricing` (USD per token) converted to pi's USD per million tokens |
| `compat` | Derived from `supported_parameters`: `max_completion_tokens` without `max_tokens` selects that field (otherwise `max_tokens`), and `reasoning` without `reasoning_effort` sends OpenRouter's `reasoning` object (otherwise `reasoning_effort`). `store` and the `developer` role are not sent. |

Entries whose `architecture.output_modalities` lacks `text`, such as image or embedding models, are skipped.

OpenRouter's effort names are pi's thinking levels, except that pi's `off` is the effort `none`. Each pi level the model's `supported_efforts` lists is sent as itself, and the others are marked unsupported, so `/thinking` offers only real levels. `off` sends `none` when the list has it and reasoning isn't mandatory; sending `none` explicitly matters because a server may otherwise apply its own default effort. A `null` list accepts every effort.

## Offline and failures

With `--offline` (`PI_OFFLINE`) the extension makes no requests, as with pi's other model refreshes, so its providers have no models. If a server can't be reached at startup, its provider starts empty and pi shows a warning; opening `/model` tries again. Once a list has loaded, a failed refresh keeps the last list.

## Development

```sh
npm test    # node --test; Node 22.19 or later runs the TypeScript directly
```

`src/catalog.ts` holds the conversion and has no pi imports, so the tests run under plain Node. `src/index.ts` registers the providers with pi. `test/fixtures/llm-launcher-models.json` is a model list captured from `llm-launcher --bridge`.

## License

Licensed under the [Apache License 2.0](LICENSE).
