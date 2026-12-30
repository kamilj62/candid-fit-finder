import { isZeroCostMode } from "./cost-mode.ts";

export type AIProviderKind = "ollama" | "anthropic";

export type AIProviderConfig =
  | {
    kind: "ollama";
    baseUrl: string;
    model: string;
    timeoutMs: number;
    contextTokens: number;
    outputTokens: number;
  }
  | {
    kind: "anthropic";
    apiKey: string;
    model: string;
    timeoutMs: number;
    outputTokens: number;
    zeroCostMode: boolean;
  };

export type StructuredAIRequest = {
  system: string;
  userPrompt: string;
  schema: Record<string, unknown>;
  temperature: 0;
};

export type AIProvider = {
  kind: AIProviderKind;
  generateStructured(request: StructuredAIRequest, signal?: AbortSignal): Promise<string>;
};

export type AIProviderErrorCode = "configuration" | "unavailable" | "timeout" | "cancelled" | "http" | "malformed" | "truncated" | "busy" | "zero_cost_mode";

export class AIProviderError extends Error {
  constructor(readonly code: AIProviderErrorCode, readonly provider: AIProviderKind, readonly status?: number) {
    super(`AI provider ${code}`);
    this.name = "AIProviderError";
  }
}

type Environment = Record<string, string | undefined>;

function boundedInteger(env: Environment, name: string, fallback: number, minimum: number, maximum: number): number {
  const value = env[name];
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) throw new Error("AI provider configuration is invalid");
  return number;
}

function providerUrl(value: string, requireLoopback: boolean): string {
  try {
    const url = new URL(value);
    const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (!new Set(["http:", "https:"]).has(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("invalid");
    }
    if (requireLoopback && !localHosts.has(url.hostname.toLowerCase())) throw new Error("invalid");
    return url.origin;
  } catch {
    throw new Error("AI provider configuration is invalid");
  }
}

export function resolveAIProviderConfig(
  env: Environment,
  options: { defaultProvider?: AIProviderKind; requireOllamaLoopback?: boolean } = {},
): AIProviderConfig {
  const kind = (env.AI_PROVIDER?.trim().toLowerCase() || options.defaultProvider) as AIProviderKind | undefined;
  if (kind === "ollama") {
    const model = env.OLLAMA_MODEL?.trim() || "llama3.2:3b";
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,100}$/.test(model)) throw new Error("AI provider configuration is invalid");
    return {
      kind,
      baseUrl: providerUrl(env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434", options.requireOllamaLoopback === true),
      model,
      timeoutMs: boundedInteger(env, "AI_REQUEST_TIMEOUT_MS", 300_000, 300_000, 300_000),
      contextTokens: boundedInteger(env, "OLLAMA_NUM_CTX", 8_192, 2_048, 8_192),
      outputTokens: boundedInteger(env, "AI_MAX_OUTPUT_TOKENS", 2_200, 256, 3_000),
    };
  }
  if (kind === "anthropic") {
    const apiKey = env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) throw new Error("AI provider configuration is invalid");
    const model = env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-5";
    if (model.length > 120) throw new Error("AI provider configuration is invalid");
    return {
      kind,
      apiKey,
      model,
      timeoutMs: boundedInteger(env, "AI_REQUEST_TIMEOUT_MS", 18_000, 1_000, 120_000),
      outputTokens: boundedInteger(env, "AI_MAX_OUTPUT_TOKENS", 2_200, 256, 3_000),
      zeroCostMode: isZeroCostMode(env),
    };
  }
  throw new Error("AI_PROVIDER must explicitly select ollama or anthropic");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function createAIProvider(config: AIProviderConfig, fetcher: typeof fetch = fetch): AIProvider {
  return {
    kind: config.kind,
    async generateStructured(request, callerSignal) {
      if (config.kind === "anthropic" && config.zeroCostMode) {
        throw new AIProviderError("zero_cost_mode", config.kind);
      }
      const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
      try {
        const response = config.kind === "ollama"
          ? await fetcher(`${config.baseUrl}/api/chat`, {
            method: "POST",
            redirect: "error",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: config.model,
              stream: false,
              format: request.schema,
              messages: [
                { role: "system", content: request.system },
                { role: "user", content: request.userPrompt },
              ],
              options: { temperature: 0, num_ctx: config.contextTokens, num_predict: config.outputTokens },
              keep_alive: "5m",
            }),
          })
          : await fetcher("https://api.anthropic.com/v1/messages", {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              "x-api-key": config.apiKey,
              "anthropic-version": "2023-06-01",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: config.model,
              system: request.system,
              messages: [{ role: "user", content: request.userPrompt }],
              max_tokens: config.outputTokens,
              temperature: 0,
            }),
          });

        if (signal.aborted) throw signal.reason;
        if (!response.ok) throw new AIProviderError("http", config.kind, response.status);
        const data: unknown = await response.json().catch(() => null);
        if (!isRecord(data)) throw new AIProviderError("malformed", config.kind);
        if (config.kind === "ollama") {
          if (data.done_reason === "length") throw new AIProviderError("truncated", config.kind);
          if (!isRecord(data.message) || typeof data.message.content !== "string" || !data.message.content.trim()) {
            throw new AIProviderError("malformed", config.kind);
          }
          return data.message.content;
        }
        if (!Array.isArray(data.content)) throw new AIProviderError("malformed", config.kind);
        const text = data.content.flatMap((block: unknown) =>
          isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []
        ).join("\n");
        if (!text.trim()) throw new AIProviderError("malformed", config.kind);
        return text;
      } catch (error) {
        if (error instanceof AIProviderError) throw error;
        if (callerSignal?.aborted) {
          const reasonName = callerSignal.reason instanceof Error ? callerSignal.reason.name : "";
          throw new AIProviderError(reasonName === "TimeoutError" ? "timeout" : "cancelled", config.kind);
        }
        if (timeoutSignal.aborted || isTimeout(error)) throw new AIProviderError("timeout", config.kind);
        throw new AIProviderError("unavailable", config.kind);
      }
    },
  };
}

export function createConcurrencyGuard(limit: number, provider: AIProviderKind = "ollama") {
  if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw new Error("AI concurrency configuration is invalid");
  let active = 0;
  return {
    async run<T>(operation: () => Promise<T>): Promise<T> {
      if (active >= limit) throw new AIProviderError("busy", provider);
      active += 1;
      try {
        return await operation();
      } finally {
        active -= 1;
      }
    },
  };
}
