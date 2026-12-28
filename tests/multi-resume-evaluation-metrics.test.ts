import { describe, expect, it } from "vitest";
import { aggregatePrecision, labelSuitableResumeIds, precisionAt } from "../scripts/multi-resume-evaluation-metrics.ts";

describe("multi-résumé benchmark metrics", () => {
  it("uses only available primary results as P@K denominators for short lists", () => {
    expect(precisionAt([true, false, true], 5)).toEqual({ numerator: 2, denominator: 3, value: 2 / 3 });
    expect(precisionAt([], 10)).toEqual({ numerator: 0, denominator: 0, value: 0 });
  });

  it("reports correctly weighted combined precision and candidate macro precision", () => {
    const aggregate = aggregatePrecision([
      { numerator: 2, denominator: 3, value: 2 / 3 },
      { numerator: 4, denominator: 5, value: 4 / 5 },
    ]);
    expect(aggregate).toMatchObject({ numerator: 6, denominator: 8, micro: 0.75 });
    expect(aggregate.macro).toBeCloseTo((2 / 3 + 4 / 5) / 2);
  });

  it("keeps manually authored no-suitable labels empty and rejects unknown or unmappable labels", () => {
    const candidate = { id: "synthetic", resumes: [
      { id: "ml-v1", category: "AI/ML Engineer" },
      { id: "swe-v1", category: "Software Engineer" },
    ] };
    expect(labelSuitableResumeIds([candidate], { family: "none", suitableResumeKinds: [] }).get("synthetic")).toEqual(new Set());
    expect(() => labelSuitableResumeIds([candidate], { family: "bad", suitableResumeKinds: ["unknown"] })).toThrow("Unknown résumé suitability label");
    expect(() => labelSuitableResumeIds([candidate], { family: "python", suitableResumeKinds: ["python"] })).toThrow("has no résumé for suitability label");
  });
});
