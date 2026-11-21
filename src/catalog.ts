// Turns an OpenAI-compatible server's model list into pi model definitions. Reads OpenRouter's
// model-list fields (name, context_length, top_provider, architecture, reasoning,
// supported_parameters, pricing), with fallbacks for vLLM- and llama.cpp-style entries.
// No pi imports, so the tests run under plain Node.
import { execSync } from "node:child_process";

export const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiLevel = (typeof PI_LEVELS)[number];
export type ThinkingLevelMap = Record<PiLevel, string | null>;

// pi's own defaults for a models.json entry without these fields.
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const DEFAULT_TIMEOUT_MS = 3_000;
const SERVER_FIELDS = ["name", "baseUrl", "apiKey", "headers", "contextWindow", "maxTokens", "timeoutMs", "compat", "models"];
const OVERRIDE_FIELDS = ["name", "reasoning", "thinkingLevelMap", "input", "contextWindow", "maxTokens", "compat"];

type Json = Record<string, unknown>;

/** Per-model corrections for a server whose model list lacks or misstates something. */
export interface ModelOverride {
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Partial<ThinkingLevelMap>;
  input?: ("text" | "image")[];
  contextWindow?: number;
  maxTokens?: number;
  compat?: Json;
}

export interface Server {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  headers: Record<string, string>;
  contextWindow?: number;
  maxTokens?: number;
  timeoutMs: number;
  compat: Json;
  models: Record<string, ModelOverride>;
}

export interface PiModel {
  id: string;
  name: string;
  reasoning: boolean;
  thinkingLevelMap?: Partial<ThinkingLevelMap>;
  input: ("text" | "image")[];
  contextWindow: number;
  maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  compat: Json;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(...values: unknown[]): number | undefined {
  return values.find((v): v is number => Number.isSafeInteger(v) && (v as number) > 0);
}

/** Remove // and /* comments outside strings, as pi does for its own JSON files. */
export function stripComments(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
    } else if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Resolve a pi config value: a leading !command uses its output; $NAME and ${NAME} read the
 * environment; $$ and $! are a literal $ and !. Undefined when a variable is unset or the
 * command fails, as pi treats it.
 */
export function resolveValue(value: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (value.startsWith("!")) {
    try {
      const output = execSync(value.slice(1), { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
      return output.trim() || undefined;
    } catch {
      return undefined;
    }
  }
  let missing = false;
  const resolved = value.replace(/\$\$|\$!|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (match, braced, bare) => {
    if (match === "$$") return "$";
    if (match === "$!") return "!";
    const found = env[braced ?? bare];
    if (found === undefined) missing = true;
    return found ?? "";
  });
  return missing ? undefined : resolved;
}

function check(condition: boolean, where: string, message: string): void {
  if (!condition) throw new Error(`${where} ${message}`);
}

function optionalCount(raw: Json, key: string, where: string): number | undefined {
  if (raw[key] === undefined) return undefined;
  check(positive(raw[key]) !== undefined, `${where}.${key}`, "must be a positive integer");
  return raw[key] as number;
}

function knownFields(raw: Json, fields: string[], where: string): void {
  const unknown = Object.keys(raw).find((key) => !fields.includes(key));
  check(unknown === undefined, `${where}.${unknown}`, "is not a known setting");
}

function parseOverride(raw: unknown, where: string): ModelOverride {
  check(isObject(raw), where, "must be an object");
  const o = raw as Json;
  knownFields(o, OVERRIDE_FIELDS, where);
  check(o.name === undefined || typeof o.name === "string", `${where}.name`, "must be a string");
  check(o.reasoning === undefined || typeof o.reasoning === "boolean", `${where}.reasoning`, "must be true or false");
  check(o.thinkingLevelMap === undefined || isObject(o.thinkingLevelMap), `${where}.thinkingLevelMap`, "must be an object");
  const input = o.input;
  check(
    input === undefined || (Array.isArray(input) && input.includes("text") && input.every((k) => k === "text" || k === "image")),
    `${where}.input`,
    'must be ["text"] or ["text", "image"]',
  );
  check(o.compat === undefined || isObject(o.compat), `${where}.compat`, "must be an object");
  return {
    ...(o as ModelOverride),
    contextWindow: optionalCount(o, "contextWindow", where),
    maxTokens: optionalCount(o, "maxTokens", where),
  };
}

/** Read catalog-providers.json: {"providers": {"<provider id>": {baseUrl, apiKey?, ...}}}. */
export function parseConfig(text: string, source = "catalog-providers.json"): Server[] {
  let data: unknown;
  try {
    data = JSON.parse(stripComments(text));
  } catch (error) {
    throw new Error(`${source}: ${(error as Error).message}`);
  }
  check(isObject(data) && isObject(data.providers), source, 'needs a "providers" object');
  return Object.entries((data as Json).providers as Json).map(([id, raw]) => {
    const where = `${source}: providers.${id}`;
    check(isObject(raw), where, "must be an object");
    const r = raw as Json;
    knownFields(r, SERVER_FIELDS, where);
    check(typeof r.baseUrl === "string" && /^https?:\/\/[^/]/.test(r.baseUrl), `${where}.baseUrl`, "must be an http(s) URL");
    for (const key of ["name", "apiKey"]) {
      check(r[key] === undefined || typeof r[key] === "string", `${where}.${key}`, "must be a string");
    }
    const headers = r.headers ?? {};
    check(isObject(headers) && Object.values(headers).every((v) => typeof v === "string"), `${where}.headers`, "must map names to strings");
    check(r.compat === undefined || isObject(r.compat), `${where}.compat`, "must be an object");
    check(r.models === undefined || isObject(r.models), `${where}.models`, "must be an object keyed by model ID");
    const models = Object.fromEntries(
      Object.entries((r.models ?? {}) as Json).map(([model, o]) => [model, parseOverride(o, `${where}.models.${model}`)]),
    );
    return {
      id,
      name: (r.name as string | undefined) ?? id,
      baseUrl: (r.baseUrl as string).replace(/\/+$/, ""),
      // pi lists a provider's models only once it has a key; a keyless local server ignores this one.
      apiKey: (r.apiKey as string | undefined) ?? "local",
      headers: headers as Record<string, string>,
      contextWindow: optionalCount(r, "contextWindow", where),
      maxTokens: optionalCount(r, "maxTokens", where),
      timeoutMs: optionalCount(r, "timeoutMs", where) ?? DEFAULT_TIMEOUT_MS,
      compat: (r.compat ?? {}) as Json,
      models,
    };
  });
}

/**
 * pi thinking levels from OpenRouter's reasoning object. Effort names match pi's levels, except
 * that pi's off is the effort none. A null supported_efforts accepts every effort.
 */
export function thinkingLevels(reasoning: Json): ThinkingLevelMap {
  const efforts = Array.isArray(reasoning.supported_efforts) ? reasoning.supported_efforts : null;
  const offers = (effort: string) => efforts === null || efforts.includes(effort);
  const map = {} as ThinkingLevelMap;
  for (const level of PI_LEVELS) {
    if (level === "off") map.off = reasoning.mandatory !== true && offers("none") ? "none" : null;
    else map[level] = offers(level) ? level : null;
  }
  return map;
}

/** OpenRouter prices are USD per token, as strings; pi's are USD per million tokens. */
function perMillion(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Number((n * 1e6).toPrecision(12)) : 0;
}

/** One model-list entry as a pi chat model, or undefined for a model that doesn't output text. */
export function toPiModel(entry: Json, server: Server): PiModel | undefined {
  const id = entry.id as string;
  const architecture = isObject(entry.architecture) ? entry.architecture : {};
  const outputs = architecture.output_modalities;
  if (Array.isArray(outputs) && !outputs.includes("text")) return undefined;
  const top = isObject(entry.top_provider) ? entry.top_provider : {};
  const meta = isObject(entry.meta) ? entry.meta : {};
  const limits = isObject(entry.per_request_limits) ? entry.per_request_limits : {};
  const params = Array.isArray(entry.supported_parameters) ? (entry.supported_parameters as unknown[]) : undefined;
  const lists = (name: string) => params?.includes(name) === true;
  const override = server.models[id] ?? {};

  const contextWindow =
    override.contextWindow ??
    positive(top.context_length, entry.context_length, entry.max_model_len, meta.n_ctx, entry.context_window) ??
    server.contextWindow ??
    DEFAULT_CONTEXT_WINDOW;
  const maxTokens = Math.min(
    override.maxTokens ?? positive(top.max_completion_tokens, limits.completion_tokens) ?? server.maxTokens ?? DEFAULT_MAX_TOKENS,
    contextWindow,
  );
  const inputs = architecture.input_modalities;
  const input = override.input ?? (Array.isArray(inputs) && inputs.includes("image") ? ["text", "image"] : ["text"]);

  // A reasoning object names the efforts; supported_parameters alone only says thinking exists.
  const listed = isObject(entry.reasoning) ? thinkingLevels(entry.reasoning) : undefined;
  const reasoning = override.reasoning ?? (listed !== undefined || lists("reasoning_effort") || lists("reasoning"));
  const thinkingLevelMap = override.thinkingLevelMap ?? listed;

  const compat: Json = {
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: lists("max_completion_tokens") && !lists("max_tokens") ? "max_completion_tokens" : "max_tokens",
  };
  if (reasoning) {
    compat.supportsReasoningEffort = true;
    compat.thinkingFormat = lists("reasoning") && !lists("reasoning_effort") ? "openrouter" : "openai";
  }
  const pricing = isObject(entry.pricing) ? entry.pricing : {};
  return {
    id,
    name: override.name ?? (typeof entry.name === "string" && entry.name ? entry.name : id),
    reasoning,
    ...(reasoning && thinkingLevelMap && { thinkingLevelMap }),
    input,
    contextWindow,
    maxTokens,
    cost: {
      input: perMillion(pricing.prompt),
      output: perMillion(pricing.completion),
      cacheRead: perMillion(pricing.input_cache_read),
      cacheWrite: perMillion(pricing.input_cache_write),
    },
    compat: { ...compat, ...server.compat, ...override.compat },
  };
}

/** A /models reply's chat models, in the server's order, first entry per ID. */
export function toPiModels(body: unknown, server: Server): PiModel[] {
  const list = isObject(body) ? (Array.isArray(body.data) ? body.data : body.models) : undefined;
  if (!Array.isArray(list)) throw new Error("model list has no data array");
  const seen = new Set<string>();
  const models: PiModel[] = [];
  for (const entry of list) {
    if (!isObject(entry) || typeof entry.id !== "string" || !entry.id || seen.has(entry.id)) continue;
    seen.add(entry.id);
    const model = toPiModel(entry, server);
    if (model) models.push(model);
  }
  return models;
}

/** A short reason for a failed discovery: Node's fetch reports a refused connection as "fetch failed". */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError") return "timed out";
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : error.message;
}

/** Fetch the server's /models and convert it. Rejects when the server is down or answers badly. */
export async function discover(server: Server, signal?: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<PiModel[]> {
  const headers: Record<string, string> = { accept: "application/json" };
  for (const [name, value] of Object.entries(server.headers)) {
    const resolved = resolveValue(value, env);
    if (resolved !== undefined) headers[name.toLowerCase()] = resolved;
  }
  const key = resolveValue(server.apiKey, env);
  if (key && headers.authorization === undefined) headers.authorization = `Bearer ${key}`;
  const timeout = AbortSignal.timeout(server.timeoutMs);
  const response = await fetch(`${server.baseUrl}/models`, {
    headers,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`GET /models returned HTTP ${response.status}`);
  return toPiModels(await response.json(), server);
}
