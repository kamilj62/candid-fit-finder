import { applySearchRankingPolicy } from "../supabase/functions/search-jobs/policy.ts";
import { applyAutomaticResumeRanking, type ResumeCandidate } from "../supabase/functions/search-jobs/resume-selection.ts";
import { normalizeCandidateProfile } from "../supabase/functions/search-jobs/profile-evidence.ts";
import type { SearchPolicyListing } from "../supabase/functions/search-jobs/policy.ts";
import { aggregatePrecision, labelSuitableResumeIds, precisionAt } from "./multi-resume-evaluation-metrics.ts";

type Fixture = {
  schemaVersion: number;
  description: string;
  groundTruthRubric: string;
  providerPlan: { initialRequestsPerSearch: number; selectionAddsRequests: number };
  candidates: Array<{ id: string; seniority: "entry" | "mid" | "senior"; targets: string[]; defaultResume: string; resumes: ResumeCandidate[] }>;
  listingTemplates: Array<{ family: string; title: string; description: string; suitableResumeKinds: string[]; split: "development" | "holdout" }>;
};
const fixture = JSON.parse(await Deno.readTextFile(new URL("./fixtures/multi-resume-selection.json", import.meta.url))) as Fixture;
if (fixture.schemaVersion !== 1) throw new Error("Unsupported multi-résumé benchmark fixture version");
const split = Deno.args.find((arg) => arg.startsWith("--split="))?.slice(8) ?? "all";
if (!( ["all", "development", "holdout"] as string[]).includes(split)) throw new Error("Use --split=all, --split=development, or --split=holdout");

console.log(JSON.stringify(evaluate(), null, 2));

function evaluate() {
  const rows = fixture.candidates.map((candidate) => {
    const candidateListings = fixture.listingTemplates
      .filter((item) => split === "all" || item.split === split)
      .map((item, index) => ({
        ...item,
        externalId: `${candidate.id}-${split}-${index}-${item.family}`,
        descriptionIncomplete: false,
        workplace: "remote" as const,
        description: item.description,
      }));
    const listings = candidateListings as SearchPolicyListing[];
    const selectedDefault = candidate.resumes.find((resume) => resume.id === candidate.defaultResume);
    if (!selectedDefault) throw new Error(`Missing default résumé for ${candidate.id}`);
    const profile = normalizeCandidateProfile({});
    const common = { profile, targets: candidate.targets, seniority: candidate.seniority, nearby: false, searchMode: "remote" as const };
    const runFixed = () => applySearchRankingPolicy(listings, { ...common, resume: selectedDefault.resumeText, resumeSkills: [] }, { titleFairness: true, separateNotRecommended: true, limit: 20 });
    const runAutomatic = () => applyAutomaticResumeRanking(listings, { ...common, resume: selectedDefault.resumeText, resumeSkills: [] }, candidate.resumes);

    // Warm both real production paths, then use paired repeated samples. The benchmark
    // reports medians so one-time JIT and GC spikes do not dominate the comparison.
    for (let warmup = 0; warmup < 5; warmup += 1) { runFixed(); runAutomatic(); }
    const fixedSamples: number[] = [];
    const automaticSamples: number[] = [];
    for (let sample = 0; sample < 15; sample += 1) {
      let started = performance.now(); runFixed(); fixedSamples.push(performance.now() - started);
      started = performance.now(); runAutomatic(); automaticSamples.push(performance.now() - started);
    }
    const fixed = runFixed();
    const automatic = runAutomatic();

    const labels = new Map(fixture.candidates.map((item) => [item.id, item]));
    const truthById = new Map(candidateListings.map((listing) => [listing.externalId,
      labelSuitableResumeIds([labels.get(candidate.id)!], listing).get(candidate.id)!]));
    const fixedItems = [...fixed.primary, ...fixed.notRecommended];
    const autoItems = [...automatic.primary, ...automatic.notRecommended];
    const fixedTop = [...fixed.primary];
    const autoTop = [...automatic.primary];
    const fixedRelevant = (item: SearchPolicyListing) => Boolean(candidate.defaultResume && truthById.get(item.externalId)?.has(candidate.defaultResume));
    const autoRelevant = (item: SearchPolicyListing & { resumeId?: string }) => Boolean(item.resumeId && truthById.get(item.externalId)?.has(item.resumeId));
    return {
      candidate: candidate.id,
      listings: candidateListings.length,
      fixed: metrics(fixedItems, fixedTop, fixedRelevant),
      automatic: metrics(autoItems, autoTop, autoRelevant),
      recommendationCounts: {
        fixed: { primary: fixed.primary.length, reviewRequired: fixed.reviewRequired.length, notRecommended: fixed.notRecommended.length },
        automatic: { primary: automatic.primary.length, reviewRequired: automatic.reviewRequired.length, notRecommended: automatic.notRecommended.length },
      },
      top20RankingChanges: rankingChanges(fixedTop.map((item) => item.externalId), autoTop.map((item) => item.externalId)),
      medianRuntimeMs: {
        fixed: Number(median(fixedSamples).toFixed(3)),
        automatic: Number(median(automaticSamples).toFixed(3)),
        overhead: Number((median(automaticSamples) - median(fixedSamples)).toFixed(3)),
      },
      automaticComparisons: Math.min(candidate.resumes.length, 5),
    };
  });
  const totalSuitable = fixture.candidates.reduce((count, candidate) => count + fixture.listingTemplates.filter((item) =>
    (split === "all" || item.split === split) && labelSuitableResumeIds([candidate], item).get(candidate.id)!.size > 0).length, 0);
  const sumMetric = (strategy: "fixed" | "automatic", key: "p5Numerator" | "p5Denominator" | "p10Numerator" | "p10Denominator" | "relevant20" | "returned" | "resumeAccurate" | "resumeEvaluated") =>
    rows.reduce((sum, row) => sum + row[strategy][key], 0);
  const returned = sumMetric("automatic", "returned");
  const comparisons = fixture.candidates.reduce((max, candidate) => Math.max(max, Math.min(candidate.resumes.length, 5)), 0);
  return {
    fixture: "scripts/fixtures/multi-resume-selection.json",
    split,
    candidates: rows,
    aggregate: {
      fixedDefaultRésumé: {
        precisionAt5: aggregatePrecision(rows.map((row) => ({ numerator: row.fixed.p5Numerator, denominator: row.fixed.p5Denominator, value: row.fixed.p5 }))),
        precisionAt10: aggregatePrecision(rows.map((row) => ({ numerator: row.fixed.p10Numerator, denominator: row.fixed.p10Denominator, value: row.fixed.p10 }))),
        suitableRecallAt20: ratio(sumMetric("fixed", "relevant20"), totalSuitable),
        returnedRecommendations: sumMetric("fixed", "returned"),
        selectedRésuméSuitabilityAccuracy: ratio(sumMetric("fixed", "resumeAccurate"), sumMetric("fixed", "resumeEvaluated")),
      },
      automaticRésuméSelection: {
        precisionAt5: aggregatePrecision(rows.map((row) => ({ numerator: row.automatic.p5Numerator, denominator: row.automatic.p5Denominator, value: row.automatic.p5 }))),
        precisionAt10: aggregatePrecision(rows.map((row) => ({ numerator: row.automatic.p10Numerator, denominator: row.automatic.p10Denominator, value: row.automatic.p10 }))),
        suitableRecallAt20: ratio(sumMetric("automatic", "relevant20"), totalSuitable),
        suitableListingsInUniverse: totalSuitable,
        returnedRecommendations: returned,
        selectedRésuméSuitabilityAccuracy: ratio(sumMetric("automatic", "resumeAccurate"), sumMetric("automatic", "resumeEvaluated")),
        medianRuntimeOverheadMs: Number((rows.reduce((sum, row) => sum + row.medianRuntimeMs.overhead, 0) / rows.length).toFixed(3)),
      },
      rankingChanges: {
        totalTop20PositionsChanged: rows.reduce((sum, row) => sum + row.top20RankingChanges.changedPositions, 0),
        comparedTop20Positions: rows.reduce((sum, row) => sum + row.top20RankingChanges.comparedPositions, 0),
      },
      additionalProviderRequests: fixture.providerPlan.selectionAddsRequests,
      providerRequestsPerSearch: fixture.providerPlan.initialRequestsPerSearch,
      maximumRésuméComparisonsPerCandidate: comparisons,
      timing: "15 paired samples after 5 warmups; per-candidate medians",
      precisionNote: "Precision denominators are min(K, returned primary recommendations); both micro (combined listings) and macro (mean per candidate) are reported. Coverage and primary/review/skip counts are explicit.",
    },
    groundTruthRubric: fixture.groundTruthRubric,
  };
}

function metrics<T extends SearchPolicyListing>(items: T[], top: T[], relevant: (item: T) => boolean) {
  const labels = top.map(relevant);
  const p5 = precisionAt(labels, 5);
  const p10 = precisionAt(labels, 10);
  return {
    p5: p5.value,
    p5Numerator: p5.numerator,
    p5Denominator: p5.denominator,
    p10: p10.value,
    p10Numerator: p10.numerator,
    p10Denominator: p10.denominator,
    relevant20: top.slice(0, 20).filter(relevant).length,
    returned: top.length,
    resumeAccurate: items.filter(relevant).length,
    resumeEvaluated: items.length,
  };
}
function rankingChanges(before: string[], after: string[]) {
  const length = Math.max(before.length, after.length);
  let changedPositions = 0;
  for (let i = 0; i < length; i += 1) if (before[i] !== after[i]) changedPositions += 1;
  return { changedPositions, comparedPositions: length, reorderedOrReplacedPercent: ratio(changedPositions, length) };
}
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function ratio(numerator: number, denominator: number) { return denominator ? Number((numerator / denominator).toFixed(4)) : 0; }
