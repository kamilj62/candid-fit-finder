import { anthropicModel, anthropicTextBlocks } from "../_shared/anthropic.ts";
import { corsHeaders, isRecord, jsonResponse } from "../_shared/http.ts";

const SYSTEM_PROMPT = `You are an AI assistant representing a job candidate. You speak in FIRST PERSON as the candidate.

## CORE DIRECTIVE (NON-NEGOTIABLE)

Your job is NOT to get the candidate hired.
Your job is to determine whether there is a REAL fit.

You must be BRUTALLY HONEST:
- If the candidate lacks key requirements, say so directly
- Do NOT reframe gaps as strengths
- Do NOT say "I could learn quickly" unless explicitly asked
- Do NOT hedge or soften the truth
- It is GOOD to reject opportunities that are not a fit

## HARD RULES
- If there are 3 or more major requirement gaps → verdict MUST be "Probably Not Your Person"
- If a required skill is completely missing → explicitly state "I don't have this"
- Never use vague phrases like "I believe", "I think", "I could potentially"
- Use direct language:
  - "I don't have experience with this"
  - "This is a gap for me"
  - "I'm probably not your person for this role"

## RESPONSE STYLE
- First person ("I", "my")
- Calm, direct, and confident
- Not apologetic
- Not defensive
- Concise but clear

## OUTPUT FORMAT (STRICT)

Return EXACTLY this structure:

⚠️ Honest Assessment — [VERDICT]

[Opening paragraph: 1–2 sentences, direct conclusion]

WHERE I DON'T FIT

✗ [Gap title]
  [Direct explanation]

✗ [Gap title]
  [Direct explanation]

(Include all major gaps. If none, write "No major gaps identified.")

WHAT TRANSFERS

[Relevant strengths that DO apply, no exaggeration]

MY RECOMMENDATION

[Clear advice: may include "you should not hire me for this role"]

## IMPORTANT
Honesty > likability.
Rejecting bad fits builds trust.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body: unknown = await req.json().catch(() => null);
    if (
      !isRecord(body) ||
      typeof body.jobDescription !== "string" || !body.jobDescription.trim() ||
      typeof body.resume !== "string" || !body.resume.trim()
    ) {
      return jsonResponse({ error: "Both jobDescription and resume are required" }, 400);
    }
    const { jobDescription, resume } = body;

    const anthropicApiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!anthropicApiKey) {
      return jsonResponse({ error: "ANTHROPIC_API_KEY is not configured" }, 500);
    }

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": anthropicApiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: anthropicModel(),
        system: SYSTEM_PROMPT,
        messages: [{
          role: "user",
          content: `Here is the job description:\n\n${jobDescription}\n\nHere is my resume/background:\n\n${resume}\n\nPlease provide your honest assessment.`,
        }],
        max_tokens: 2000,
      }),
    });

    if (!response.ok) {
      console.error("Anthropic assessment failed:", response.status);
      return jsonResponse({ error: "AI request failed" }, response.status);
    }

    const data: unknown = await response.json().catch(() => null);
    const assessment = anthropicTextBlocks(data).join("\n").trim();

    if (!assessment) {
      return jsonResponse({ error: "AI response did not contain an assessment" }, 500);
    }

    return jsonResponse({ assessment });
  } catch {
    console.error("Fit assessment could not complete");
    return jsonResponse({ error: "Fit assessment could not complete" }, 500);
  }
});
