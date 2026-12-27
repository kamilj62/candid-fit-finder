import { beforeEach, describe, expect, it } from "vitest";
import { clearResumeProposalCache, readResumeProposalCache, writeResumeProposalCache } from "@/features/agent/resume-proposal-cache";

const baseline = {
  ownerId: "owner-a",
  source: "Synthetic résumé text with a school and a project.",
  provider: "ollama",
  parserRevision: "parser-v1",
  parserConfigRevision: "config-v1",
  result: { proposal: { education: [], projects: [], fullName: "Synthetic Person" }, incomplete: false },
};

beforeEach(() => sessionStorage.clear());

describe("resume proposal cache", () => {
  it("reuses a validated-result envelope for the same owner, content, provider, and parser configuration", async () => {
    expect(await writeResumeProposalCache(baseline)).toBe(true);
    expect(await readResumeProposalCache(baseline)).toEqual(baseline.result);
    const stored = Object.keys(sessionStorage).map((key) => sessionStorage.getItem(key) ?? "").join(" ");
    expect(stored).not.toContain(baseline.source);
  });

  it("does not share cached suggestions across authenticated owners", async () => {
    await writeResumeProposalCache(baseline);
    expect(await readResumeProposalCache({ ...baseline, ownerId: "owner-b" })).toBeNull();
  });

  it("clears deleted owner's cached proposals without clearing another authenticated owner's cache", async () => {
    await writeResumeProposalCache(baseline);
    await writeResumeProposalCache({ ...baseline, ownerId: "owner-b" });
    expect(clearResumeProposalCache("owner-a")).toBe(true);
    expect(await readResumeProposalCache(baseline)).toBeNull();
    expect(await readResumeProposalCache({ ...baseline, ownerId: "owner-b" })).toEqual(baseline.result);
  });

  it.each([
    ["changed résumé content", { source: `${baseline.source} Updated.` }],
    ["changed provider", { provider: "anthropic" }],
    ["changed parser version", { parserRevision: "parser-v2" }],
    ["changed parser configuration", { parserConfigRevision: "config-v2" }],
  ])("invalidates cached suggestions when %s", async (_label, change) => {
    await writeResumeProposalCache(baseline);
    expect(await readResumeProposalCache({ ...baseline, ...change })).toBeNull();
  });
});
