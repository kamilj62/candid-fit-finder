import { extractSkills } from "../supabase/functions/search-jobs/fit.ts";
import { applySearchRankingPolicy, type SearchPolicyInput, type SearchPolicyListing } from "../supabase/functions/search-jobs/policy.ts";
import { normalizeCandidateProfile } from "../supabase/functions/search-jobs/profile-evidence.ts";

type Truth = "suitable" | "unsuitable" | "uncertain";
type Candidate = {
  id: string;
  resume: string;
  profile: unknown;
  seniority: "entry" | "mid";
  targets: string[];
  searchMode: "remote" | "nearby" | "both";
};
type Fixture = {
  candidateId: string;
  truth: Truth;
  rationale: string;
  listing: SearchPolicyListing;
};

// Fictional, manually labeled fixtures. Ground truth is defined from the
// evidence in each rationale, independently of the ranking implementation.
const candidates: Candidate[] = [
  { id: "early-ai", resume: "Python SQL React FastAPI Docker AWS machine learning computer vision LLM projects", profile: { eligibility: {} }, seniority: "entry", targets: ["Software Engineer", "Machine Learning Engineer", "Python Developer"], searchMode: "both" },
  { id: "zero-years", resume: "Python SQL Git Docker FastAPI", profile: { eligibility: { professional_experience_years: { status: "confirmed", years: 0 } } }, seniority: "entry", targets: ["Software Engineer", "Python Developer"], searchMode: "both" },
  { id: "experienced-swe", resume: "4 years professional software engineering experience. Python React SQL AWS", profile: { education: [{ institution: "Synthetic State University", program: "Bachelor of Science in Computer Science", degree_level: "bachelors", field_of_study: "Computer Science", completion_status: "completed", enrollment_status: "completed", confirmation_status: "confirmed" }], eligibility: { education_history_complete: true, professional_experience_years: { status: "confirmed", years: 4 } } }, seniority: "mid", targets: ["Software Engineer", "Python Developer"], searchMode: "both" },
  { id: "doctoral-unknown", resume: "Python machine learning PyTorch research", profile: { eligibility: {} }, seniority: "entry", targets: ["Machine Learning Engineer"], searchMode: "remote" },
  { id: "doctoral-ineligible", resume: "Python machine learning PyTorch", profile: { eligibility: { education_history_complete: true, current_enrollment: { status: "contradicted", degree_level: "doctoral" }, recent_graduate: { status: "confirmed", degree_level: "doctoral", graduation_date: "2026-06-01" } } }, seniority: "entry", targets: ["Machine Learning Engineer"], searchMode: "remote" },
];

const fixtures: Fixture[] = [];
function add(candidateId: string, id: string, title: string, description: string, truth: Truth, rationale: string, overrides: Partial<SearchPolicyListing> = {}) {
  fixtures.push({ candidateId, truth, rationale, listing: { externalId: id, title, description, descriptionIncomplete: false, workplace: "remote", ...overrides } });
}

// High technical alignment with unresolved mandatory experience competes against
// moderate but verified eligible opportunities. Duplicate duration wording is
// intentionally one underlying unresolved requirement.
add("early-ai", "early-prod-1", "Machine Learning Engineer", "Minimum qualifications: Python, FastAPI, and 3–5+ years of production machine learning experience.", "uncertain", "Technical overlap is high, but the mandatory production duration is unconfirmed.");
add("early-ai", "early-prod-2", "ML Software Engineer", "Required: Python, FastAPI. Applicants must have 3 years of professional production ML experience.", "uncertain", "Mandatory production duration is not confirmed.");
add("early-ai", "early-moderate-eligible", "Applied Software Engineer", "Required: Python, SQL, and experience building reliable internal tools. Preferred: Kubernetes.", "suitable", "Mandatory skills are evidenced; Kubernetes is preferred only.");
add("early-ai", "early-duplicate-years", "Software Engineer", "Minimum requirements: 3 years of professional experience. Experience requirements: 3–5+ years of professional experience. Required: Python.", "uncertain", "Repeated experience wording is one unresolved eligibility condition.");
add("early-ai", "early-alternative-unknown", "Software Engineer", "Minimum requirements: Bachelor's degree in Computer Science or equivalent professional experience of five (5) years. Required: Python.", "uncertain", "Neither connected alternative has confirmed evidence.");
add("early-ai", "early-multiple-unknown", "Research Engineer", "A PhD is required. Applicants must currently be enrolled in a doctoral program. Must be a U.S. citizen. Required: Python.", "uncertain", "Doctoral eligibility and citizenship are independent unresolved requirements.", { providerMetadata: { provider: "usajobs" } });
add("early-ai", "early-preferred-missing", "Python Developer", "Required: Python. Preferred: Go and Kubernetes.", "suitable", "Missing preferred skills do not create an eligibility conflict.");
add("early-ai", "early-nearby-onsite", "Software Engineer", "Required: Python. On-site work at the Los Angeles office.", "suitable", "The verified nearby duty station is within the selected radius.", { workplace: "onsite", locationDistanceStatus: "verified", nearestDutyStationMiles: 8, queryTitle: "Software Engineer" });
add("early-ai", "early-generic", "Software Engineer", "Required: Python and SQL. New graduates and project experience are welcome.", "suitable", "Generic title has no incompatible seniority or eligibility requirement.");
add("early-ai", "early-remote", "Python Developer", "Required: Python. Fully remote within the United States.", "suitable", "Remote terms and geography align with candidate preferences.");

// This duplicate candidate fixture uses remote-only mode to exercise workplace
// conflict separately from the nearby-capable candidate above.
candidates.push({ ...candidates[0], id: "early-ai-remote", searchMode: "remote" });
add("early-ai-remote", "remote-conflict", "Software Engineer", "Required: Python. Hybrid work schedule is required three days each week at the office.", "unsuitable", "Explicit hybrid attendance conflicts with this candidate's remote-only search.", { workplace: "remote" });
add("early-ai-remote", "remote-compatible", "Software Engineer", "Required: Python. Fully remote within the United States.", "suitable", "Remote workplace and geography are explicit and compatible.");
add("early-ai-remote", "remote-unknown", "Python Developer", "Required: Python. Workplace arrangement is not stated.", "uncertain", "Remote eligibility is unknown.", { workplace: "unknown" });

// Confirmed zero years, unknown education history, and preferred-only criteria.
add("zero-years", "zero-five-years", "Software Engineer", "Minimum requirements: 5 years of professional software engineering experience. Required: Python and SQL.", "unsuitable", "Confirmed zero professional years conflicts with the mandatory minimum.");
add("zero-years", "zero-entry", "Junior Python Developer", "Entry-level role. Required: Python and SQL. Preferred: cloud experience.", "suitable", "Entry-level requirements are supported.");
add("zero-years", "zero-preferred-years", "Associate Software Engineer", "Required: Python and SQL. Preferred: 3 years of professional experience.", "suitable", "The experience duration is preferred, not mandatory.");
add("zero-years", "zero-generic-1", "Software Engineer", "Required: Python. Build and test product features with a small team.", "suitable", "Generic title has no incompatible seniority or duration requirement.");
add("zero-years", "zero-generic-2", "Python Developer", "Required: Python and SQL. Entry-level applicants are encouraged.", "suitable", "Mandatory skills are evidenced.");
add("zero-years", "zero-generic-3", "Software Developer", "Required: Python. The role supports early-career contributors.", "suitable", "No mandatory conflict is stated.");
add("zero-years", "zero-prod", "ML Engineer", "Must have 2+ years of production ML experience. Required: Python.", "unsuitable", "Confirmed zero production years conflicts with the mandatory minimum.");
add("zero-years", "zero-unknown-degree", "Software Engineer", "Bachelor's degree in Computer Science required. Required: Python.", "uncertain", "Education history is incomplete and degree eligibility is unknown.");
add("zero-years", "zero-other", "Junior Backend Engineer", "Required: Python and SQL. Responsibilities include API development and testing.", "suitable", "Requirements are supported; responsibilities are not added as requirements.");
add("zero-years", "zero-other-2", "Associate Python Developer", "Required: Python. Preferred: Docker.", "suitable", "Preferred Docker is not mandatory.");

// Explicit equivalent pathways, degree coverage, and four-versus-five-year cases.
add("experienced-swe", "exp-three-years", "Software Engineer", "Minimum requirements: 3 years of professional software engineering experience. Required: Python and SQL.", "suitable", "Confirmed four professional years meet the minimum.");
add("experienced-swe", "exp-equivalent", "Software Engineer", "Minimum requirements: Bachelor's degree in Computer Science or equivalent professional experience of four years. Required: Python.", "suitable", "Confirmed four years meet the explicitly connected alternative.");
add("experienced-swe", "exp-duplicate", "Backend Engineer", "Minimum requirements: 3 years of professional experience. Experience requirements: 3–5+ years of professional experience. Required: Python.", "suitable", "Confirmed duration satisfies duplicated wording; duplicate should not add another penalty.");
add("experienced-swe", "exp-preferred", "Software Engineer", "Required: Python and SQL. Preferred: PhD and Kubernetes.", "suitable", "Missing preferred credentials do not affect mandatory eligibility.");
add("experienced-swe", "exp-five-years", "Senior Software Engineer", "Minimum requirements: 5 years of professional experience. Required: Python and SQL.", "unsuitable", "Four confirmed years are below the mandatory five-year minimum.");
add("experienced-swe", "exp-nearby", "Software Engineer", "Required: Python. On-site attendance in Los Angeles.", "suitable", "Verified duty station is within radius.", { workplace: "onsite", locationDistanceStatus: "verified", nearestDutyStationMiles: 5 });
add("experienced-swe", "exp-unknown-distance", "Software Engineer", "Required: Python. On-site attendance in Los Angeles.", "uncertain", "Distance cannot be verified.", { workplace: "onsite", locationDistanceStatus: "unknown" });
add("experienced-swe", "exp-generic-1", "Software Engineer", "Required: Python and SQL. Preferred: mentoring.", "suitable", "Mandatory skills are supported.");
add("experienced-swe", "exp-generic-2", "Python Developer", "Required: Python. Build and maintain backend services.", "suitable", "No incompatible mandatory duration or location.");
add("experienced-swe", "exp-generic-3", "Application Engineer", "Required: Python and SQL. Remote within the United States.", "suitable", "Mandatory skills and remote geography align.");

// Unknown and incompatible doctoral eligibility, including recent-graduate OR
// alternatives evaluated independently from current enrollment.
add("doctoral-unknown", "phd-unknown-current", "Machine Learning PhD Intern", "Applicants must currently be enrolled in a PhD program in economics or a related field. Required: Python.", "uncertain", "Current doctoral enrollment is unknown.");
add("doctoral-unknown", "phd-unknown-alternative", "Doctoral Research Intern", "Minimum Requirements:\nCurrently enrolled PhD students or candidates who graduated within the past 2 years are eligible. Required: Python.", "uncertain", "Neither pathway is confirmed.");
add("doctoral-unknown", "phd-unknown-degree", "Research Scientist", "PhD in Machine Learning required. Required: Python.", "uncertain", "No confirmed completed doctorate is recorded.");
add("doctoral-unknown", "phd-general-1", "Machine Learning Engineer", "Required: Python and machine learning experience. Preferred: PhD.", "suitable", "Doctorate is preferred only.");
add("doctoral-unknown", "phd-general-2", "AI Engineer", "Required: Python. Develop and evaluate applied machine learning features.", "suitable", "No mandatory doctoral condition.");
add("doctoral-unknown", "phd-general-3", "Machine Learning Engineer", "Required: Python and SQL.", "suitable", "Mandatory qualifications align.");
add("doctoral-unknown", "phd-general-4", "ML Engineer", "Required: Python. Preferred: publication record.", "suitable", "No mandatory enrollment condition.");
add("doctoral-unknown", "phd-general-5", "Machine Learning Engineer", "Required: Python and SQL. Remote role.", "suitable", "No mandatory doctoral eligibility.");
add("doctoral-unknown", "phd-general-6", "Applied Scientist", "Required: Python. Preferred: doctoral degree.", "suitable", "Missing preferred degree is not an eligibility penalty.");
add("doctoral-unknown", "phd-general-7", "Research Engineer", "Required: Python. Coursework or project evidence is accepted.", "suitable", "No mandatory enrollment condition.");
add("doctoral-unknown", "phd-general-8", "Machine Learning Engineer", "Required: Python. Remote in the United States.", "suitable", "No mandatory doctoral requirement.");

add("doctoral-ineligible", "phd-ineligible-current", "Machine Learning PhD Intern", "Applicants must currently be enrolled in a PhD program in economics or a related field. Required: Python.", "unsuitable", "Confirmed declaration contradicts mandatory current enrollment.");
add("doctoral-ineligible", "phd-recent-alternative", "Doctoral Research Intern", "Minimum Requirements:\nCurrently enrolled PhD students or candidates who graduated within the past 2 years are eligible. Required: Python.", "suitable", "Confirmed recent doctoral graduation independently satisfies the OR pathway.");
add("doctoral-ineligible", "phd-general-1", "Machine Learning Engineer", "Required: Python and machine learning experience. Preferred: PhD.", "suitable", "Doctorate is preferred only.");
add("doctoral-ineligible", "phd-general-2", "AI Engineer", "Required: Python. Develop and evaluate applied machine learning features.", "suitable", "No mandatory doctoral condition.");
add("doctoral-ineligible", "phd-general-3", "Machine Learning Engineer", "Required: Python and SQL.", "suitable", "Mandatory qualifications align.");
add("doctoral-ineligible", "phd-general-4", "ML Engineer", "Required: Python. Preferred: publication record.", "suitable", "No mandatory enrollment condition.");
add("doctoral-ineligible", "phd-general-5", "Machine Learning Engineer", "Required: Python and SQL. Remote role.", "suitable", "No mandatory doctoral eligibility.");
add("doctoral-ineligible", "phd-general-6", "Applied Scientist", "Required: Python. Preferred: doctoral degree.", "suitable", "Missing preferred degree is not a mandatory conflict.");
add("doctoral-ineligible", "phd-general-7", "Research Engineer", "Required: Python. Coursework or project evidence is accepted.", "suitable", "No mandatory enrollment condition.");
add("doctoral-ineligible", "phd-general-8", "ML Engineer", "Required: Python. Remote within the United States.", "suitable", "No mandatory doctoral condition.");

const configurations = [
  { id: "baseline-5f80472", firstUnknownPenalty: 0, disableEligibilityPenalty: true },
  { id: "first-15", firstUnknownPenalty: 15, disableEligibilityPenalty: false },
  { id: "first-25", firstUnknownPenalty: 25, disableEligibilityPenalty: false },
  { id: "first-35", firstUnknownPenalty: 35, disableEligibilityPenalty: false },
];
const baseline = evaluateConfiguration(0, true);
const comparisons = configurations.map((configuration) => {
  const result = evaluateConfiguration(configuration.firstUnknownPenalty, configuration.disableEligibilityPenalty);
  return { id: configuration.id, firstUnknownPenalty: configuration.firstUnknownPenalty, ...result, recommendationChangesFromBaseline: compareRecommendations(baseline, result) };
});
const defaultConfiguration = comparisons.find((item) => item.id === "first-25");
if (!defaultConfiguration) throw new Error("Missing default-penalty benchmark run");
if (defaultConfiguration.metrics.confirmedIneligibleInPrimary !== 0) throw new Error("Confirmed-ineligible listing leaked into primary results");
const earlyRows = defaultConfiguration.candidates.find((item) => item.candidateId === "early-ai")?.rankings ?? [];
const penaltyFor = (id: string) => earlyRows.find((item) => item.id === id)?.penalty;
if (penaltyFor("early-duplicate-years") !== 25) throw new Error("Duplicate mandatory experience was not deduplicated");
if (penaltyFor("early-multiple-unknown") !== 45) throw new Error("Independent unresolved requirements did not hit the 45-point cap");
if (penaltyFor("early-preferred-missing") !== 0) throw new Error("Preferred-only requirements received an eligibility penalty");
const moderateEligible = earlyRows.find((item) => item.id === "early-moderate-eligible");
const highUnknown = earlyRows.find((item) => item.id === "early-prod-1");
if (!moderateEligible || !highUnknown || moderateEligible.rank >= highUnknown.rank) throw new Error("The default penalty failed to place the suitable moderate-match above the unresolved high-overlap comparison");
if (highUnknown.penalty !== 25) throw new Error("Default first-unresolved penalty is not 25 points");

const output = {
  benchmark: "Targeted eligibility-ranking benchmark",
  fixtureVersion: 1,
  baselineCommit: "5f8047216ab3400410dfc1f576eee351eb45112c",
  baselineDefinition: "Commit 5f80472's pre-adjustment score ordering, reproduced by the shared production policy with all eligibility penalties disabled; eligibility assessment, recommendation rules, fixtures, labels, and all other ranking settings are identical.",
  candidateCount: candidates.length,
  listingCount: fixtures.length,
  labels: { suitable: "Synthetic candidate evidence and stated preferences satisfy the mandatory requirement and location/workplace constraints", unsuitable: "A confirmed mandatory conflict or explicit remote-only workplace conflict exists", uncertain: "The listing or candidate evidence does not establish mandatory eligibility" },
  configurations: comparisons,
};
console.log(JSON.stringify(output, null, 2));

function evaluateConfiguration(firstUnknownPenalty: number, disableEligibilityPenalty = false) {
  const candidateResults = candidates.map((candidate) => {
    const rows = fixtures.filter((fixture) => fixture.candidateId === candidate.id);
    const input: SearchPolicyInput = {
      resume: candidate.resume,
      resumeSkills: extractSkills(candidate.resume),
      profile: normalizeCandidateProfile(candidate.profile),
      targets: candidate.targets,
      seniority: candidate.seniority,
      nearby: candidate.searchMode !== "remote",
      searchMode: candidate.searchMode,
    };
    const policy = applySearchRankingPolicy(rows.map(({ listing }) => listing), input, {
      titleFairness: true,
      separateNotRecommended: true,
      limit: 20,
      initialUnknownEligibilityPenalty: firstUnknownPenalty,
      disableEligibilityPenalty,
    });
    const truthById = new Map(rows.map((fixture) => [fixture.listing.externalId, fixture]));
    const top5 = policy.primary.slice(0, 5);
    const top10 = policy.primary.slice(0, 10);
    return {
      candidateId: candidate.id,
      suitableUniverse: rows.filter((fixture) => fixture.truth === "suitable").length,
      returned: policy.primary.length,
      suitableReturned: policy.primary.filter((item) => truthById.get(item.externalId)?.truth === "suitable").length,
      top5Suitable: top5.filter((item) => truthById.get(item.externalId)?.truth === "suitable").length,
      top10Suitable: top10.filter((item) => truthById.get(item.externalId)?.truth === "suitable").length,
      confirmedIneligiblePrimary: policy.primary.filter((item) => item.eligibilityAssessment.status === "incompatible").length,
      unresolvedTop5: top5.filter((item) => item.eligibilityAssessment.status === "unknown").length,
      unresolvedTop10: top10.filter((item) => item.eligibilityAssessment.status === "unknown").length,
      rankings: policy.primary.map((item, index) => ({
        id: item.externalId,
        rank: index + 1,
        truth: truthById.get(item.externalId)?.truth,
        eligibility: item.eligibilityAssessment.status,
        recommendation: item.recommendation,
        originalScore: item.originalFitScore,
        adjustedScore: item.fitScore,
        penalty: item.eligibilityPenalty,
      })),
      notRecommended: policy.notRecommended.map((item) => ({ id: item.externalId, truth: truthById.get(item.externalId)?.truth, eligibility: item.eligibilityAssessment.status, recommendation: item.recommendation })),
    };
  });
  const denominator5 = candidateResults.reduce((sum, item) => sum + Math.min(5, item.returned), 0);
  const denominator10 = candidateResults.reduce((sum, item) => sum + Math.min(10, item.returned), 0);
  const suitableUniverse = candidateResults.reduce((sum, item) => sum + item.suitableUniverse, 0);
  const suitableReturned = candidateResults.reduce((sum, item) => sum + item.suitableReturned, 0);
  return {
    metrics: {
      precisionAt5: denominator5 ? candidateResults.reduce((sum, item) => sum + item.top5Suitable, 0) / denominator5 : 0,
      suitableInTop5: candidateResults.reduce((sum, item) => sum + item.top5Suitable, 0),
      evaluatedTop5Slots: denominator5,
      precisionAt10: denominator10 ? candidateResults.reduce((sum, item) => sum + item.top10Suitable, 0) / denominator10 : 0,
      suitableInTop10: candidateResults.reduce((sum, item) => sum + item.top10Suitable, 0),
      evaluatedTop10Slots: denominator10,
      recallAt20: suitableUniverse ? suitableReturned / suitableUniverse : 0,
      confirmedIneligibleInPrimary: candidateResults.reduce((sum, item) => sum + item.confirmedIneligiblePrimary, 0),
      unresolvedEligibilityTop5: candidateResults.reduce((sum, item) => sum + item.unresolvedTop5, 0),
      unresolvedEligibilityTop10: candidateResults.reduce((sum, item) => sum + item.unresolvedTop10, 0),
      returned: candidateResults.reduce((sum, item) => sum + item.returned, 0),
      suitableUniverse,
      suitableReturned,
    },
    candidates: candidateResults,
  };
}

function compareRecommendations(base: ReturnType<typeof evaluateConfiguration>, current: ReturnType<typeof evaluateConfiguration>) {
  const baseByKey = new Map(base.candidates.flatMap((candidate) => candidate.rankings.map((row) => [`${candidate.candidateId}:${row.id}`, row] as const)));
  let recommendationChanged = 0;
  let rankChanged = 0;
  let total = 0;
  const changedListings: string[] = [];
  for (const candidate of current.candidates) for (const row of candidate.rankings) {
    total += 1;
    const previous = baseByKey.get(`${candidate.candidateId}:${row.id}`);
    if (previous?.recommendation !== row.recommendation) recommendationChanged += 1;
    if (previous?.rank !== row.rank) {
      rankChanged += 1;
      changedListings.push(`${candidate.candidateId}:${row.id}:${previous?.rank ?? "not in primary"}->${row.rank}`);
    }
  }
  return { recommendationChanged, rankChanged, total, changedListings };
}
