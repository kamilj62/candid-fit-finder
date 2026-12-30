import { describe, expect, it, vi } from "vitest";
import { AIProviderError, createAIProvider, createConcurrencyGuard, resolveAIProviderConfig } from "../supabase/functions/_shared/ai-provider.ts";
import { RESUME_PROFILE_JSON_SCHEMA } from "../shared/resume-profile.ts";

describe("AI provider configuration and structured requests", () => {
  it("selects Ollama for local use with bounded loopback defaults", () => {
    expect(resolveAIProviderConfig({}, { defaultProvider: "ollama", requireOllamaLoopback: true })).toMatchObject({
      kind: "ollama", baseUrl: "http://127.0.0.1:11434", model: "llama3.2:3b", timeoutMs: 300_000,
      contextTokens: 8192, outputTokens: 2200,
    });
    expect(() => resolveAIProviderConfig({ AI_PROVIDER: "ollama", AI_REQUEST_TIMEOUT_MS: "60000" })).toThrow(/configuration/);
    expect(resolveAIProviderConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "server-secret" })).toMatchObject({ timeoutMs: 18_000 });
    expect(() => resolveAIProviderConfig({ AI_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://0.0.0.0:11434" }, { requireOllamaLoopback: true })).toThrow();
  });

  it("requires explicit provider selection except for the local development default", () => {
    expect(() => resolveAIProviderConfig({})).toThrow(/explicitly select/);
    expect(resolveAIProviderConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "server-secret" })).toMatchObject({ kind: "anthropic" });
    expect(() => resolveAIProviderConfig({ AI_PROVIDER: "anthropic" })).toThrow();
  });

  it("fails closed for paid provider adapters unless the server explicitly opts out of zero-cost mode", async () => {
    const deniedFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ content: [{ type: "text", text: "should not run" }] }));
    const defaultConfig = resolveAIProviderConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "configured-secret" });
    expect(defaultConfig).toMatchObject({ zeroCostMode: true });
    const denied = createAIProvider(defaultConfig, deniedFetch);
    await expect(denied.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ code: "zero_cost_mode" });
    expect(deniedFetch).not.toHaveBeenCalled();

    const allowedFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ content: [{ type: "text", text: "allowed test fixture" }] }));
    const explicitlyEnabled = createAIProvider(resolveAIProviderConfig({
      CFF_ZERO_COST_MODE: "false", AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "configured-secret",
    }), allowedFetch);
    await explicitlyEnabled.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 });
    expect(allowedFetch).toHaveBeenCalledOnce();
  });

  it("sends the strict schema, zero temperature, and bounded context to Ollama", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: { content: "{}" } }));
    const provider = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), fetcher);
    await provider.generateStructured({ system: "safe", userPrompt: "synthetic only", schema: RESUME_PROFILE_JSON_SCHEMA, temperature: 0 });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("http://127.0.0.1:11434/api/chat");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "llama3.2:3b", stream: false, format: RESUME_PROFILE_JSON_SCHEMA,
      options: { temperature: 0, num_ctx: 8192, num_predict: 2200 },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports sanitized timeouts, malformed output, and provider HTTP status", async () => {
    const timeout = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), vi.fn<typeof fetch>().mockRejectedValue(Object.assign(new Error("private details"), { name: "TimeoutError" })));
    await expect(timeout.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ code: "timeout" });
    const malformed = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: { content: "" } })));
    await expect(malformed.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ code: "malformed" });
    const truncated = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), vi.fn<typeof fetch>().mockResolvedValue(Response.json({ done_reason: "length", message: { content: "{" } })));
    await expect(truncated.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ code: "truncated" });
    const unavailable = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 500 })));
    await expect(unavailable.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ code: "http", status: 500 });
    expect(new AIProviderError("timeout", "ollama").message).not.toContain("private details");
  });

  it("does not fall back to Anthropic when Ollama is unavailable", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const provider = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), fetcher);
    await expect(provider.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 })).rejects.toMatchObject({ provider: "ollama", code: "unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toContain("127.0.0.1");
  });

  it("propagates caller cancellation into the active provider fetch and reports it separately from timeout", async () => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      requestSignal = init?.signal as AbortSignal;
      requestSignal.addEventListener("abort", () => reject(requestSignal?.reason), { once: true });
    }));
    const provider = createAIProvider(resolveAIProviderConfig({}, { defaultProvider: "ollama" }), fetcher);
    const pending = provider.generateStructured({ system: "", userPrompt: "", schema: {}, temperature: 0 }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled", provider: "ollama" });
    expect(requestSignal?.aborted).toBe(true);
  });

  it("allows one in-flight model request and releases the slot after completion", async () => {
    const guard = createConcurrencyGuard(1, "ollama");
    let finish: (() => void) | undefined;
    const first = guard.run(() => new Promise<void>((resolve) => { finish = resolve; }));
    await expect(guard.run(async () => undefined)).rejects.toMatchObject({ code: "busy", provider: "ollama" });
    finish?.();
    await first;
    await expect(guard.run(async () => "ready")).resolves.toBe("ready");
  });
});
