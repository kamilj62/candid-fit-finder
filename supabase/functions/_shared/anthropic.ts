import { isRecord } from "./http.ts";

export function anthropicModel(): string {
  return Deno.env.get("ANTHROPIC_MODEL")?.trim() || "claude-sonnet-5-5";
}

export function anthropicTextBlocks(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.content)) return [];

  return data.content.flatMap((block: unknown) =>
    isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []
  );
}
