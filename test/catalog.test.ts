import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { describeError, discover, parseConfig, resolveValue, stripComments, thinkingLevels, toPiModels } from "../src/catalog.ts";

// Shaped like `llm-launcher --bridge` output: OpenRouter-style name, context_length, input_modalities,
// reasoning and supported_parameters.
const launcher = JSON.parse(readFileSync(new URL("fixtures/llm-launcher-models.json", import.meta.url), "utf8"));

function server(settings = {}) {
  return parseConfig(JSON.stringify({ providers: { local: { baseUrl: "http://127.0.0.1:8090/v1", ...settings } } }))[0];
}

const QWEN_LEVELS = { off: "none", minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null };

test("launcher presets become pi models with their effort levels", () => {
  const models = toPiModels(launcher, server({ maxTokens: 32768 }));
  assert.equal(models.length, launcher.data.length);
  const text = models.find((m) => m.id === "text-128k");
  assert.deepEqual(text, {
    id: "text-128k",
    name: "Example text model 128K",
    reasoning: true,
    thinkingLevelMap: QWEN_LEVELS,
    input: ["text"],
    contextWindow: 131072,
    maxTokens: 32768,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: true,
      thinkingFormat: "openai",
    },
  });
  assert.deepEqual(models.find((m) => m.id === "vision-128k")?.input, ["text", "image"]);
  assert.ok(models.every((m) => m.reasoning && JSON.stringify(m.thinkingLevelMap) === JSON.stringify(QWEN_LEVELS)));
});

test("OpenRouter entries: provider limits, open effort lists, request fields and prices", () => {
  const [model, ...rest] = toPiModels(
    {
      data: [
        {
          id: "vendor/thinker",
          name: "Thinker",
          context_length: 400000,
          top_provider: { context_length: 200000, max_completion_tokens: 64000 },
          architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] },
          reasoning: { supported_efforts: null, mandatory: true },
          supported_parameters: ["reasoning", "max_completion_tokens", "tools"],
          pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" },
        },
        { id: "vendor/painter", architecture: { output_modalities: ["image"] } },
        { id: "vendor/thinker", name: "duplicate" },
      ],
    },
    server(),
  );
  assert.equal(rest.length, 0);
  assert.equal(model.contextWindow, 200000);
  assert.equal(model.maxTokens, 64000);
  assert.deepEqual(model.input, ["text", "image"]);
  assert.deepEqual(model.thinkingLevelMap, {
    off: null,
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  });
  assert.equal(model.compat.thinkingFormat, "openrouter");
  assert.equal(model.compat.maxTokensField, "max_completion_tokens");
  assert.deepEqual(model.cost, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 });
});

test("plain, vLLM and llama.cpp entries fall back to other context fields and defaults", () => {
  const models = toPiModels(
    {
      data: [
        { id: "plain", object: "model" },
        { id: "vllm", max_model_len: 32768 },
        { id: "llama", meta: { n_ctx: 8192, n_ctx_train: 262144 }, supported_parameters: ["reasoning_effort"] },
      ],
    },
    server({ contextWindow: 65536 }),
  );
  assert.deepEqual(
    models.map((m) => [m.id, m.contextWindow, m.maxTokens, m.reasoning, m.thinkingLevelMap]),
    [
      ["plain", 65536, 16384, false, undefined],
      ["vllm", 32768, 16384, false, undefined],
      ["llama", 8192, 8192, true, undefined],
    ],
  );
  assert.equal(models[0].name, "plain");
  assert.equal(models[0].compat.supportsReasoningEffort, undefined);
  assert.equal(models[2].compat.thinkingFormat, "openai");
});

test("overrides and provider compat apply over the model list", () => {
  const [model] = toPiModels(
    { data: [{ id: "local-qwen", context_length: 131072 }] },
    server({
      compat: { sendSessionAffinityHeaders: true, maxTokensField: "max_completion_tokens" },
      models: {
        "local-qwen": {
          name: "Local Qwen",
          reasoning: true,
          thinkingLevelMap: { off: "none", medium: "medium" },
          input: ["text", "image"],
          maxTokens: 8192,
          compat: { thinkingFormat: "qwen-chat-template" },
        },
      },
    }),
  );
  assert.equal(model.name, "Local Qwen");
  assert.deepEqual(model.thinkingLevelMap, { off: "none", medium: "medium" });
  assert.deepEqual(model.input, ["text", "image"]);
  assert.equal(model.maxTokens, 8192);
  assert.equal(model.compat.sendSessionAffinityHeaders, true);
  assert.equal(model.compat.maxTokensField, "max_completion_tokens");
  assert.equal(model.compat.thinkingFormat, "qwen-chat-template");
});

test("effort lists: a mandatory or none-less list has no off", () => {
  assert.equal(thinkingLevels({ supported_efforts: ["high", "low"] }).off, null);
  assert.equal(thinkingLevels({ supported_efforts: ["high", "none"], mandatory: true }).off, null);
  assert.equal(thinkingLevels({ supported_efforts: ["high", "none"] }).off, "none");
  assert.equal(thinkingLevels({ supported_efforts: [] }).medium, null);
});

test("config: comments, defaults and actionable errors", () => {
  const [parsed] = parseConfig(`{
    // comment
    "providers": { "bridge": { "baseUrl": "http://host:8090/v1/", /* trailing slash dropped */ "headers": { "X-A": "//not a comment" } } }
  }`);
  assert.equal(parsed.name, "bridge");
  assert.equal(parsed.baseUrl, "http://host:8090/v1");
  assert.equal(parsed.apiKey, "local");
  assert.equal(parsed.timeoutMs, 3000);
  assert.deepEqual(parsed.headers, { "X-A": "//not a comment" });
  for (const [providers, message] of [
    [{ x: {} }, "providers.x.baseUrl must be an http(s) URL"],
    [{ x: { baseUrl: "ftp://h" } }, "baseUrl must be"],
    [{ x: { baseUrl: "http://h", port: 1 } }, "providers.x.port is not a known setting"],
    [{ x: { baseUrl: "http://h", maxTokens: 0 } }, "maxTokens must be a positive integer"],
    [{ x: { baseUrl: "http://h", headers: { a: 1 } } }, "headers must map names to strings"],
    [{ x: { baseUrl: "http://h", models: { m: { input: ["image"] } } } }, "models.m.input must be"],
    [{ x: { baseUrl: "http://h", models: { m: { context: 1 } } } }, "models.m.context is not a known setting"],
  ] as const) {
    assert.throws(() => parseConfig(JSON.stringify({ providers })), { message: new RegExp(message.replace(/[()[\]]/g, "\\$&")) });
  }
  assert.throws(() => parseConfig("{}"), /needs a "providers" object/);
  assert.throws(() => parseConfig("{"), /catalog-providers.json: /);
});

test("config values resolve like pi's", () => {
  const env = { KEY: "secret" };
  assert.equal(resolveValue("$KEY", env), "secret");
  assert.equal(resolveValue("Bearer ${KEY}", env), "Bearer secret");
  assert.equal(resolveValue("$MISSING", env), undefined);
  assert.equal(resolveValue("$$KEY $!x", env), "$KEY !x");
  assert.equal(resolveValue("!echo ${KEY:-fallback}", {}), "fallback");
  assert.equal(resolveValue("!exit 1", env), undefined);
  assert.equal(stripComments('{"a": "http://x" // c\n}'), '{"a": "http://x" \n}');
});

test("discover fetches /models with the resolved key and headers", async () => {
  const seen: Record<string, string | undefined>[] = [];
  const http = createServer((request, response) => {
    seen.push({ url: request.url, authorization: request.headers.authorization, extra: request.headers["x-extra"] as string });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(launcher));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  try {
    const local = server({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "$BRIDGE_KEY", headers: { "X-Extra": "$BRIDGE_KEY" } });
    const models = await discover(local, undefined, { BRIDGE_KEY: "k" });
    assert.equal(models.length, launcher.data.length);
    assert.deepEqual(seen, [{ url: "/v1/models", authorization: "Bearer k", extra: "k" }]);
  } finally {
    http.close();
  }
  const closed = server({ baseUrl: `http://127.0.0.1:${port}/v1` });
  await assert.rejects(discover(closed), (error) => describeError(error) === "ECONNREFUSED");
});
