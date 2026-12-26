import { anthropicModel, anthropicTextBlocks } from "../_shared/anthropic.ts";
import { corsHeaders, isRecord, isStringArray, jsonResponse } from "../_shared/http.ts";

type TailorResponse = {
  resume: string;
  cover_letter: string;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body) || typeof body.resume !== "string" || !body.resume.trim()) {
      return jsonResponse({ error: "Missing resume" }, 400);
    }

    const { resume, job } = body;
    if (!isRecord(job) || typeof job.title !== "string" || !job.title.trim()) {
      return jsonResponse({ error: "Missing job data" }, 400);
    }

    const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
    const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY");

    const employer = typeof job.company === "string" ? job.company : "";
    const company = employer || "the employer";
    const location = typeof job.location === "string" ? job.location : "";
    const description = typeof job.description === "string" ? job.description : "";
    const reasons = isStringArray(job.reasons) ? job.reasons : [];
    const gaps = isStringArray(job.gaps) ? job.gaps : [];

    const greeting =
      company.toLowerCase() === "unknown company"
        ? "Dear Hiring Team,"
        : `Dear ${company} Hiring Team,`;

    const prompt = `
Return ONLY valid JSON:

{
  "resume": "...",
  "cover_letter": "..."
}

Candidate resume:
${resume.slice(0, 12000)}

Job:
Title: ${job.title}
Company: ${company}
Location: ${location}

Strengths:
${reasons.map((r) => `- ${r}`).join("\n")}

Gaps:
${gaps.map((g) => `- ${g}`).join("\n")}

Job description:
${description.slice(0, 8000)}
`;

    // 🔹 1. Try Anthropic
    if (ANTHROPIC_API_KEY) {
      const result = await callAnthropic(ANTHROPIC_API_KEY, prompt);
      if (result) return jsonResponse(result);
    }

    // 🔹 2. Try OpenAI
    if (OPENAI_API_KEY) {
      const result = await callOpenAI(OPENAI_API_KEY, prompt);
      if (result) return jsonResponse(result);
    }

    // 🔹 3. Final fallback
    return jsonResponse(
      buildFallbackTailoring(resume, job.title, employer, greeting, reasons)
    );
  } catch {
    console.error("Application tailoring could not complete");
    return jsonResponse({ error: "Server error" }, 500);
  }
});


// =======================
// Anthropic
// =======================

async function callAnthropic(
  key: string,
  prompt: string
): Promise<TailorResponse | null> {
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: anthropicModel(),
        max_tokens: 1800,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!res.ok) {
      console.error("Anthropic tailoring failed:", res.status);
      return null;
    }

    const data: unknown = await res.json();
    const text = anthropicTextBlocks(data).join("\n");

    return safeParse(text);
  } catch {
    console.error("Anthropic tailoring response could not be read");
    return null;
  }
}


// =======================
// OpenAI fallback
// =======================

async function callOpenAI(
  key: string,
  prompt: string
): Promise<TailorResponse | null> {
  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        input: prompt,
      }),
    });

    if (!res.ok) {
      console.error("OpenAI tailoring failed:", res.status);
      return null;
    }

    const data: unknown = await res.json();
    return safeParse(openAIText(data));
  } catch {
    console.error("OpenAI tailoring response could not be read");
    return null;
  }
}

function openAIText(data: unknown): string {
  if (!isRecord(data)) return "";
  if (typeof data.output_text === "string" && data.output_text) return data.output_text;
  if (!Array.isArray(data.output)) return "";

  return data.output.flatMap((item: unknown) => {
    if (!isRecord(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

    return item.content.flatMap((part: unknown) =>
      isRecord(part) && part.type === "output_text" && typeof part.text === "string" ? [part.text] : []
    );
  }).join("\n");
}


// =======================
// Safe JSON parse
// =======================

function safeParse(text: string): TailorResponse | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      isRecord(parsed) &&
      typeof parsed.resume === "string" && parsed.resume.trim() &&
      typeof parsed.cover_letter === "string" && parsed.cover_letter.trim()
    ) {
      return { resume: parsed.resume, cover_letter: parsed.cover_letter };
    }
  } catch {
    // Invalid provider output falls through to the next tailoring option.
  }
  return null;
}


// =======================
// Fallback (no AI)
// =======================

function buildFallbackTailoring(
  resume: string,
  title: string,
  company: string,
  greeting: string,
  reasons: string[]
): TailorResponse {
  const name = extractNameFromResume(resume);

  const fallbackResume = `${resume}

---

Tailored for ${title}
Focus on: ${reasons.join(", ") || "relevant experience"}
`;

  const fallbackCoverLetter = `${greeting}

I am excited to apply for the ${title}${company ? ` at ${company}` : ""}.

My experience aligns well with this role, especially in ${reasons.join(", ") || "software engineering"}.

I am confident I can ramp quickly and contribute effectively.

Thank you for your consideration.

Sincerely,
${name}`;

  return {
    resume: fallbackResume,
    cover_letter: fallbackCoverLetter,
  };
}


// =======================
// Name extraction
// =======================

function extractNameFromResume(resume: string): string {
  const firstLine = resume.split("\n").map((l) => l.trim()).find(Boolean) || "";

  if (
    firstLine &&
    firstLine.length < 60 &&
    !firstLine.includes("@") &&
    !firstLine.toLowerCase().includes("engineer")
  ) {
    return firstLine;
  }

  return "Your Name";
}
