import { extractSkills, type Recommendation } from "../supabase/functions/search-jobs/fit.ts";
import { applySearchRankingPolicy, type SearchPolicyOptions } from "../supabase/functions/search-jobs/policy.ts";

type GroundTruthLabel = "suitable" | "unsuitable" | "uncertain";
type Family = "software" | "ml" | "python";
interface ResumeVariant { id: string; category: string; default: boolean; text: string }
interface Candidate {
  id: string;
  experienceLevel: "entry" | "mid" | "senior";
  verifiedProfessionalYears: number;
  targetTitles: string[];
  profileEvidence: string;
  resumes: ResumeVariant[];
}
interface ListingTruth { label: GroundTruthLabel; seniorityMismatch: boolean; evidence: string }
interface Listing {
  id: string;
  family: Family;
  queryTitle: string;
  scope: "nearby" | "remote";
  providerRank: number;
  split: "development" | "holdout";
  title: string;
  company: string;
  location: string;
  workplace: "remote" | "onsite";
  coordinatesKnown: boolean;
  description: string;
  descriptionCompleteness: "full" | "excerpt";
  descriptionIncomplete: boolean;
  minimumProfessionalYears: number | null;
  entrySignalInTitle: boolean;
  kind: string;
  externalId: string;
  locationDistanceStatus?: "verified" | "unknown";
  groundTruth: Record<string, ListingTruth>;
}
interface Fixture {
  schemaVersion: number;
  description: string;
  splitDefinition: string;
  groundTruthRubric: Record<string, string>;
  candidates: Candidate[];
  listings: Listing[];
  emptyCases: Array<{ id: string; candidateId: string; family: Family; scope: string; providerRows: number; groundTruth: string }>;
}
interface Policy { id: string; name: string; options: SearchPolicyOptions; strictEntryRetrieval?: boolean }

const legacySnapshot: SearchPolicyOptions = {
  parseMinimumExperience: false,
  separateNotRecommended: false,
  titleFairness: false,
};
const policies: Policy[] = [
  { id: "pre-change", name: "Pre-change production policy (baseline)", options: legacySnapshot },
  { id: "strict-entry", name: "Strict entry-title retrieval", options: legacySnapshot, strictEntryRetrieval: true },
  { id: "broad-evidence", name: "Broad retrieval + evidence filter", options: { parseMinimumExperience: true, separateNotRecommended: false, titleFairness: false } },
  { id: "separate-skip", name: "Broad evidence + separate Not recommended", options: { parseMinimumExperience: true, separateNotRecommended: true, titleFairness: false } },
  { id: "production", name: "Implemented production policy (fairness tie-break)", options: { parseMinimumExperience: true, separateNotRecommended: true, titleFairness: true } },
];
const familyOrder: Family[] = ["software", "ml", "python"];
const fixtureUrl = new URL("./fixtures/job-discovery-benchmark.json", import.meta.url);
const fixture = JSON.parse(await Deno.readTextFile(fixtureUrl)) as Fixture;
const splitArg = Deno.args.find((arg) => arg.startsWith("--split="))?.slice("--split=".length) ?? "all";
const outputJson = Deno.args.includes("--json");
if (fixture.schemaVersion !== 1) throw new Error("Unsupported benchmark fixture version");
if (!["all", "development", "holdout"].includes(splitArg)) throw new Error("Use --split=all, --split=development, or --split=holdout");
validateFixture(fixture);
const evaluated = evaluateFixture(fixture, splitArg as "all" | "development" | "holdout");
console.log(outputJson ? JSON.stringify(evaluated, null, 2) : renderReport(evaluated));

function evaluateFixture(data: Fixture, split: "all" | "development" | "holdout") {
  const listings = data.listings.filter((item) => split === "all" || item.split === split);
  const rows = policies.map((policy) => {
    const perCandidate = data.candidates.map((candidate) => evaluatePolicy(candidate, listings, policy));
    const sum = (key: "suitableUniverse" | "suitableRetrieved" | "uncertainRetrieved" | "unsuitableRetrieved" | "suitableTop20" | "top5Suitable" | "top10Suitable" | "returned" | "seniorityMismatches" | "uncertainReturned") =>
      perCandidate.reduce((total, result) => total + result[key], 0);
    const suitableUniverse = sum("suitableUniverse");
    const suitableRetrieved = sum("suitableRetrieved");
    const familySuitable = familyOrder.filter((family) => perCandidate.some((item) => item.suitableByFamily[family] > 0)).length;
    const familyAny = familyOrder.filter((family) => perCandidate.some((item) => item.anyByFamily[family] > 0)).length;
    return {
      id: policy.id,
      name: policy.name,
      candidates: perCandidate,
      retrieval: {
        callsPerFullSearch: 6,
        candidateRows: listings.length,
        suitableRetrieved,
        uncertainRetrieved: sum("uncertainRetrieved"),
        unsuitableRetrieved: sum("unsuitableRetrieved"),
        suitableUniverse,
        suitableRetrievalRate: ratio(suitableRetrieved, suitableUniverse),
        perTitle: Object.fromEntries(familyOrder.map((family) => [family, {
          retrieved: perCandidate.reduce((total, item) => total + item.perFamily[family].retrieved, 0),
          suitableRetrieved: perCandidate.reduce((total, item) => total + item.perFamily[family].suitableRetrieved, 0),
          suitableAvailable: perCandidate.reduce((total, item) => total + item.perFamily[family].suitableAvailable, 0),
          suitableRetrievalRate: ratio(
            perCandidate.reduce((total, item) => total + item.perFamily[family].suitableRetrieved, 0),
            perCandidate.reduce((total, item) => total + item.perFamily[family].suitableAvailable, 0),
          ),
        }])),
      },
      ranking: {
        precisionAt5: sum("top5Suitable") / (5 * data.candidates.length),
        precisionAt10: sum("top10Suitable") / (10 * data.candidates.length),
        suitableRecallAt20: ratio(sum("suitableTop20"), suitableUniverse),
        seniorityMismatchRate: ratio(sum("seniorityMismatches"), sum("returned")),
        uncertaintyRate: ratio(sum("uncertainReturned"), sum("returned")),
        returned: sum("returned"),
        emptyPrimaryRuns: perCandidate.filter((item) => item.returned === 0).length,
        titleCoverage: {
          familiesWithSuitable: familySuitable,
          familiesRepresented: familyAny,
          totalFamilies: familyOrder.length,
          perTitle: Object.fromEntries(familyOrder.map((family) => [family, {
            returned: perCandidate.reduce((total, item) => total + item.perFamily[family].primary, 0),
            suitable: perCandidate.reduce((total, item) => total + item.perFamily[family].suitablePrimary, 0),
            suitableRecall: ratio(
              perCandidate.reduce((total, item) => total + item.perFamily[family].suitablePrimary, 0),
              perCandidate.reduce((total, item) => total + item.perFamily[family].suitableAvailable, 0),
            ),
          }])),
        },
        recommendationCounts: perCandidate.reduce((total, item) => addCounts(total, item.recommendationCounts), { apply: 0, maybe: 0, skip: 0 }),
        secondaryNotRecommended: perCandidate.reduce((total, item) => total + item.separateNotRecommended, 0),
      },
    };
  });
  return {
    benchmark: "Candid Fit Finder offline synthetic job discovery benchmark",
    split,
    fixtureListings: listings.length,
    candidateProfiles: data.candidates.map(({ id, experienceLevel, verifiedProfessionalYears, targetTitles, resumes }) => ({
      id, experienceLevel, verifiedProfessionalYears, targetTitles,
      resumeVariants: resumes.map(({ id: resumeId, category }) => ({ id: resumeId, category })),
    })),
    queryPlan: { targetTitles: 3, scopes: 2, initialCalls: 6, pageSize: 20, maxCandidateRows: 120 },
    emptyProviderCases: data.emptyCases,
    policies: rows,
  };
}

function evaluatePolicy(candidate: Candidate, listings: Listing[], policy: Policy) {
  const suitableUniverse = listings.filter((listing) => listing.groundTruth[candidate.id]?.label === "suitable").length;
  const buckets = new Map<string, Listing[]>();
  for (const listing of listings) {
    const key = `${listing.family}:${listing.scope}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push(listing);
    buckets.set(key, bucket);
  }
  const retrieved = [...buckets.values()].flatMap((bucket) => {
    const providerPage = [...bucket].sort((a, b) => a.providerRank - b.providerRank).slice(0, 20);
    return policy.strictEntryRetrieval ? providerPage.filter((listing) => listing.entrySignalInTitle) : providerPage;
  });
  const suitableRetrieved = retrieved.filter((listing) => listing.groundTruth[candidate.id]?.label === "suitable").length;
  const uncertainRetrieved = retrieved.filter((listing) => listing.groundTruth[candidate.id]?.label === "uncertain").length;
  const unsuitableRetrieved = retrieved.filter((listing) => listing.groundTruth[candidate.id]?.label === "unsuitable").length;
  const resume = candidate.resumes.find((item) => item.default) ?? candidate.resumes[0];
  const policyResult = applySearchRankingPolicy(retrieved.map((listing) => ({
    externalId: listing.id,
    title: listing.title,
    description: listing.description,
    descriptionIncomplete: listing.descriptionIncomplete,
    workplace: listing.workplace,
    locationDistanceStatus: listing.scope === "nearby" ? listing.coordinatesKnown ? "verified" as const : "unknown" as const : undefined,
    queryTitle: listing.queryTitle,
    fixtureListing: listing,
  })), {
    resume: resume.text,
    resumeSkills: extractSkills(resume.text),
    targets: candidate.targetTitles,
    seniority: candidate.experienceLevel,
    nearby: true,
  }, { ...policy.options, limit: 20 });
  const primary = policyResult.primary;
  const truth = (item: (typeof primary)[number]) => item.fixtureListing.groundTruth[candidate.id];
  const suitableByFamily = Object.fromEntries(familyOrder.map((family) => [family,
    primary.filter((item) => item.fixtureListing.family === family && truth(item).label === "suitable").length,
  ])) as Record<Family, number>;
  const anyByFamily = Object.fromEntries(familyOrder.map((family) => [family,
    primary.filter((item) => item.fixtureListing.family === family).length,
  ])) as Record<Family, number>;
  const perFamily = Object.fromEntries(familyOrder.map((family) => {
    const familyListings = listings.filter((listing) => listing.family === family);
    const familyRetrieved = retrieved.filter((listing) => listing.family === family);
    const familyPrimary = primary.filter((item) => item.fixtureListing.family === family);
    return [family, {
      retrieved: familyRetrieved.length,
      suitableRetrieved: familyRetrieved.filter((listing) => listing.groundTruth[candidate.id]?.label === "suitable").length,
      suitableAvailable: familyListings.filter((listing) => listing.groundTruth[candidate.id]?.label === "suitable").length,
      primary: familyPrimary.length,
      suitablePrimary: familyPrimary.filter((item) => truth(item).label === "suitable").length,
    }];
  })) as Record<Family, { retrieved: number; suitableRetrieved: number; suitableAvailable: number; primary: number; suitablePrimary: number }>;
  const recommendationCounts = countRecommendations(primary);
  return {
    candidateId: candidate.id,
    suitableUniverse,
    retrieved: retrieved.length,
    suitableRetrieved,
    uncertainRetrieved,
    unsuitableRetrieved,
    suitableTop20: primary.filter((item) => truth(item).label === "suitable").length,
    top5Suitable: primary.slice(0, 5).filter((item) => truth(item).label === "suitable").length,
    top10Suitable: primary.slice(0, 10).filter((item) => truth(item).label === "suitable").length,
    seniorityMismatches: primary.filter((item) => truth(item).seniorityMismatch).length,
    uncertainReturned: primary.filter((item) => truth(item).label === "uncertain").length,
    returned: primary.length,
    suitableByFamily,
    anyByFamily,
    perFamily,
    recommendationCounts,
    separateNotRecommended: policy.options.separateNotRecommended === false ? 0 : policyResult.notRecommended.length,
  };
}

function countRecommendations(items: Array<{ recommendation: Recommendation }>) {
  return {
    apply: items.filter((item) => item.recommendation === "apply").length,
    maybe: items.filter((item) => item.recommendation === "maybe").length,
    skip: items.filter((item) => item.recommendation === "skip").length,
  };
}

function addCounts<T extends Record<string, number>>(left: T, right: T): T {
  return Object.fromEntries(Object.keys(left).map((key) => [key, left[key] + right[key]])) as T;
}

function ratio(numerator: number, denominator: number): number | null { return denominator ? numerator / denominator : null; }
function percent(value: number | null): string { return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`; }

function renderReport(result: ReturnType<typeof evaluateFixture>): string {
  const lines = [
    `# Offline job discovery evaluation (${result.split})`,
    "",
    `Synthetic listings: ${result.fixtureListings}; candidate profiles: ${result.candidateProfiles.length}; per full search: ${result.queryPlan.initialCalls} requests × ${result.queryPlan.pageSize} rows = at most ${result.queryPlan.maxCandidateRows} candidate rows.`,
    "",
    "All ranking policies call the production `applySearchRankingPolicy` function and production fit scorer. Ground-truth labels are separately authored in the fixture. P@5/P@10 use fixed denominators; missing result slots count as non-relevant. Suitable retrieval is measured before ranking; suitable recall@20 is measured in the policy's primary list. Uncertainty is not counted as suitable or as a seniority mismatch.",
    "",
    "| Policy | P@5 | P@10 | Suitable retrieval | Suitable recall@20 | Seniority mismatch | Uncertainty | Title coverage | Returned | Empty candidate runs | Apply / Review / Skip | Secondary not recommended |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const policy of result.policies) {
    const ranking = policy.ranking;
    lines.push(`| ${policy.name} | ${percent(ranking.precisionAt5)} | ${percent(ranking.precisionAt10)} | ${percent(policy.retrieval.suitableRetrievalRate)} | ${percent(ranking.suitableRecallAt20)} | ${percent(ranking.seniorityMismatchRate)} | ${percent(ranking.uncertaintyRate)} | ${ranking.titleCoverage.familiesWithSuitable}/${ranking.titleCoverage.totalFamilies} | ${ranking.returned} | ${ranking.emptyPrimaryRuns}/${result.candidateProfiles.length} | ${ranking.recommendationCounts.apply} / ${ranking.recommendationCounts.maybe} / ${ranking.recommendationCounts.skip} | ${ranking.secondaryNotRecommended} |`);
  }
  lines.push("", "| Retrieval labels | Suitable retrieved | Uncertain retrieved | Unsuitable retrieved | Suitable available | Retrieval rate by title (software / ML / Python) |", "|---|---:|---:|---:|---:|---|");
  for (const policy of result.policies) {
    const byTitle = familyOrder.map((family) => {
      const value = policy.retrieval.perTitle[family];
      return `${family}: ${value.suitableRetrieved}/${value.suitableAvailable} (${percent(value.suitableRetrievalRate)})`;
    }).join("; ");
    lines.push(`| ${policy.name} | ${policy.retrieval.suitableRetrieved} | ${policy.retrieval.uncertainRetrieved} | ${policy.retrieval.unsuitableRetrieved} | ${policy.retrieval.suitableUniverse} | ${byTitle} |`);
  }
  lines.push("", `Synthetic empty-provider cases: ${result.emptyProviderCases.length}. Each is a provider-empty outcome, separate from policy runs that return no primary records.`, "");
  return lines.join("\n");
}

function validateFixture(data: Fixture): void {
  const expectedIds = new Set(data.candidates.map((candidate) => candidate.id));
  if (data.listings.length !== 120) throw new Error(`Expected 120 synthetic listings, found ${data.listings.length}`);
  if (data.candidates.length !== 2 || data.candidates.some((candidate) => candidate.resumes.length !== 2)) throw new Error("Expected two synthetic candidates with two résumé variants each");
  for (const listing of data.listings) {
    if (Object.keys(listing.groundTruth).length !== expectedIds.size) throw new Error(`Missing candidate labels for ${listing.id}`);
    for (const candidateId of expectedIds) {
      const label = listing.groundTruth[candidateId];
      if (!label || !["suitable", "unsuitable", "uncertain"].includes(label.label) || !label.evidence.trim()) throw new Error(`Missing independent label evidence for ${listing.id}/${candidateId}`);
    }
  }
}
