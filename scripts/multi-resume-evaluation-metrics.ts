export type ResumeLabelKind = "ml" | "python" | "software";

export type BenchmarkCandidate = {
  id: string;
  resumes: Array<{ id: string; category: string }>;
  /** Explicit fixture-author mapping; supports one version matching multiple job families. */
  suitableResumeIdsByKind?: Partial<Record<ResumeLabelKind, string[]>>;
};

export type BenchmarkListing = {
  family: string;
  suitableResumeKinds: string[];
};

/** Maps benchmark labels to candidate versions and rejects silently unscorable labels. */
export function labelSuitableResumeIds(
  candidates: BenchmarkCandidate[],
  listing: BenchmarkListing,
): Map<string, Set<string>> {
  const family: Record<ResumeLabelKind, string> = {
    ml: "ai/ml",
    python: "python",
    software: "software",
  };
  const result = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const ids = new Set<string>();
    for (const rawKind of listing.suitableResumeKinds) {
      if (!(rawKind in family)) throw new Error(`Unknown résumé suitability label: ${rawKind}`);
      const needle = family[rawKind as ResumeLabelKind];
      const explicitIds = candidate.suitableResumeIdsByKind?.[rawKind as ResumeLabelKind];
      const matching = explicitIds
        ? candidate.resumes.filter((resume) => explicitIds.includes(resume.id))
        : candidate.resumes.filter((resume) => resume.category.toLowerCase().includes(needle));
      if (!matching.length) throw new Error(`Candidate ${candidate.id} has no résumé for suitability label ${rawKind}`);
      for (const resume of matching) ids.add(resume.id);
    }
    result.set(candidate.id, ids);
  }
  return result;
}

export function precisionAt(items: boolean[], k: 5 | 10) {
  const denominator = Math.min(k, items.length);
  const numerator = items.slice(0, k).filter(Boolean).length;
  return { numerator, denominator, value: denominator ? numerator / denominator : 0 };
}

export function aggregatePrecision(rows: Array<{ numerator: number; denominator: number; value: number }>) {
  const numerator = rows.reduce((sum, row) => sum + row.numerator, 0);
  const denominator = rows.reduce((sum, row) => sum + row.denominator, 0);
  return {
    numerator,
    denominator,
    micro: denominator ? numerator / denominator : 0,
    macro: rows.length ? rows.reduce((sum, row) => sum + row.value, 0) / rows.length : 0,
  };
}
