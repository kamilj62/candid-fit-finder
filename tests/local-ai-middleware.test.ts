import { describe, expect, it, vi } from "vitest";
import { resolveAIProviderConfig } from "../supabase/functions/_shared/ai-provider.ts";
import { RESUME_PARSER_REVISION } from "../supabase/functions/_shared/resume-parser.ts";
import { createLocalResumeHandler, LOCAL_RESUME_TOTAL_DEADLINE_MS } from "../scripts/local-ai/middleware.ts";

const userId = "81639c92-e478-48b8-9db5-8c6492793030";
const resumeText = "Synthetic Candidate\nUniversity of Example — BS Computer Science\nPython";
const proposal = {
  fullName: "Synthetic Candidate", contactEmail: null, phone: null, portfolioUrl: null, githubUrl: null, linkedinUrl: null,
  education: [{ institution: "University of Example", program: "BS Computer Science", start: null, end: null, evidence: "University of Example — BS Computer Science" }],
  employment: [], certifications: [], projects: [], technicalSkills: [{ name: "Python", evidence: "Python" }],
  suggestedJobTitles: [], experienceLevel: null, experienceLevelEvidence: null,
};

function setup(now = 1_000_000) {
  const calls: string[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    calls.push(`${url.origin}${url.pathname}`);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: userId, role: "authenticated", is_anonymous: false });
    if (url.pathname === "/api/chat") return Response.json({ message: { content: JSON.stringify(proposal) } });
    throw new Error("Unexpected synthetic test call");
  });
  const handler = createLocalResumeHandler({
    config: resolveAIProviderConfig({}, { defaultProvider: "ollama", requireOllamaLoopback: true }),
    supabaseUrl: "https://project.example.test", publicKey: "synthetic-public-key", fetcher, now: () => now,
  });
  const post = (body: unknown, token = "user-token", origin = "http://127.0.0.1:8080") => handler(new Request("http://127.0.0.1:8080/__local-ai/parse-resume", {
    method: "POST", headers: { authorization: `Bearer ${token}`, origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  return { post, handler, fetcher, calls, advance: (amount: number) => { now += amount; } };
}

describe("development-only authenticated local inference route", () => {
  it("blocks paid local-middleware inference by default before provider contact", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes("/auth/v1/user")) return Response.json({ id: userId, role: "authenticated", is_anonymous: false });
      throw new Error("Paid provider must not be contacted");
    });
    const handler = createLocalResumeHandler({
      config: resolveAIProviderConfig({ AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "configured-but-not-used" }),
      supabaseUrl: "https://project.example.test", publicKey: "synthetic-public-key", fetcher,
    });
    const response = await handler(new Request("http://127.0.0.1:8080/__local-ai/parse-resume", {
      method: "POST", headers: { authorization: "Bearer user-token", origin: "http://127.0.0.1:8080", "content-type": "application/json" },
      body: JSON.stringify({ consent: true, resumeText }),
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "zero_cost_mode" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses a six-minute total deadline for inference and its corrective retry", () => {
    expect(LOCAL_RESUME_TOTAL_DEADLINE_MS).toBe(360_000);
  });

  it("checks the hosted Auth identity, forwards to loopback Ollama, and returns a validated proposal", async () => {
    const { post, calls } = setup();
    const result = await post({ consent: true, resumeText });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ proposal: { fullName: "Synthetic Candidate" }, quota: { perMinute: 1, perDay: 5, remainingDay: 4 } });
    expect(calls).toEqual(["https://project.example.test/auth/v1/user", "http://127.0.0.1:11434/api/chat"]);
  });

  it("logs extraction stage counts without logging résumé contents", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const { post } = setup();
      const marker = "Synthetic private marker that must not be logged";
      const result = await post({ consent: true, resumeText: `${resumeText}\n${marker}` });
      expect(result.status).toBe(200);
      const log = info.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
      expect(log).toContain("Local AI résumé stage counts");
      expect(log).toContain("detectedSections");
      expect(log).toContain("finalRecords");
      expect(log).toContain(RESUME_PARSER_REVISION);
      expect(log).not.toContain(marker);
      expect(log).not.toContain(resumeText);
    } finally {
      info.mockRestore();
    }
  });

  it("requires authentication and consent, validates local origins, and enforces request limits", async () => {
    const { post, fetcher } = setup();
    expect((await post({ consent: true, resumeText }, "", "http://evil.example.test")).status).toBe(403);
    expect((await post({ consent: false, resumeText })).status).toBe(400);
    expect((await post({ consent: true, resumeText: "x".repeat(20_001) })).status).toBe(413);
    expect(fetcher.mock.calls.filter(([input]) => String(input).includes("/api/chat"))).toHaveLength(0);
  });

  it("keeps a per-user one-per-minute and five-per-day in-memory quota", async () => {
    const { post, advance } = setup();
    expect((await post({ consent: true, resumeText })).status).toBe(200);
    expect((await post({ consent: true, resumeText })).status).toBe(429);
    advance(60_001);
    expect((await post({ consent: true, resumeText })).status).toBe(200);
  });

  it("omits ungrounded fields, identifies an incomplete proposal, and never returns raw résumé text", async () => {
    const { post, fetcher } = setup();
    fetcher.mockImplementation(async (input) => {
      if (String(input).includes("/auth/v1/user")) return Response.json({ id: userId, role: "authenticated" });
      return Response.json({ message: { content: JSON.stringify({ ...proposal, fullName: "Invented Person" }) } });
    });
    const response = await post({ consent: true, resumeText });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ incomplete: true, incompleteFields: ["fullName"], proposal: { fullName: null } });
    expect(JSON.stringify(result)).not.toContain(resumeText);
  });

  it("propagates client cancellation into Ollama and returns a distinct cancellation status", async () => {
    const { handler, fetcher } = setup();
    let ollamaSignal: AbortSignal | undefined;
    fetcher.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/auth/v1/user") return Response.json({ id: userId, role: "authenticated" });
      ollamaSignal = init?.signal as AbortSignal;
      return new Promise((_resolve, reject) => {
        ollamaSignal?.addEventListener("abort", () => reject(ollamaSignal?.reason), { once: true });
      });
    });
    const controller = new AbortController();
    const request = new Request("http://127.0.0.1:8080/__local-ai/parse-resume", {
      method: "POST", headers: { authorization: "Bearer user-token", origin: "http://127.0.0.1:8080", "content-type": "application/json" },
      body: JSON.stringify({ consent: true, resumeText }), signal: controller.signal,
    });
    const pending = handler(request);
    await vi.waitFor(() => expect(ollamaSignal).toBeInstanceOf(AbortSignal));
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(ollamaSignal?.aborted).toBe(true);
  });
});
