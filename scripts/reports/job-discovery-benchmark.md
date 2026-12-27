# Job discovery policy benchmark

This is a deterministic, offline synthetic evaluation. It makes no provider calls and changes no ground-truth labels.

## Reproduce

From the repository root, with Deno installed:

```sh
deno run --allow-read scripts/evaluate-job-discovery.ts --split=development
deno run --allow-read scripts/evaluate-job-discovery.ts --split=holdout
deno run --allow-read scripts/evaluate-job-discovery.ts --split=all
```

Use `--json` to emit machine-readable metrics.

## Fixture and method

The fixture has 120 synthetic listings: 20 in each of six title/scope buckets (Software Engineer, Machine Learning Engineer, Python Developer × nearby/remote), two synthetic early-career candidates, and separate AI/ML and software résumé variants for each candidate. All listings have independently authored `suitable`, `unsuitable`, or `uncertain` labels for both candidates plus a short rationale tied to synthetic source text/profile evidence. No actual personal or employer records are used.

The fixed split has 84 development and 36 holdout listings, keeping the title/scope families represented in both. The holdout is small and is a leakage guardrail, not a statistically powered estimate. Provider order is deliberately adversarial within each bucket: explicit senior roles and minimum-years conflicts precede ambiguous and suitable generic-title roles. This tests sensitivity to retrieval order; it is not an estimate of Adzuna ordering.

Every policy calls the same production `applySearchRankingPolicy` function and production `scoreFit` implementation. The pre-change row is the old policy snapshot with experience analysis and skip separation disabled. Strict retrieval filters the fixed provider page to entry-signaled titles. Proposed rows use broad retrieved records plus evidence-backed analysis. The production row additionally applies title representation only within a same-recommendation band no more than three fit points below that band's top record. Automatic résumé selection is deferred and is not part of this evaluation.

Retrieval metrics are computed before filtering/ranking. P@5/P@10 use fixed denominators per candidate, so missing rows cannot improve precision. Suitable recall@20 is measured in primary recommendations and review-required results. An uncertain result is not considered suitable. Seniority mismatch rate is based on independently labeled explicit level or minimum-experience conflicts in the primary set. Counts aggregate both candidates.

## Results

| Split / policy | P@5 | P@10 | Suitable retrieval | Suitable recall@20 | Seniority mismatch | Uncertainty | Returned | Apply / review / skip | Suitable title coverage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Development — pre-change baseline | 10.0% | 40.0% | 100.0% | 41.7% | 25.0% | 12.5% | 40 | 40 / 0 / 0 | 3/3 |
| Development — strict entry-title retrieval | 100.0% | 100.0% | 50.0% | 50.0% | 0.0% | 0.0% | 36 | 30 / 2 / 4 | 3/3 |
| Development — broad evidence filter, no skip separation | 80.0% | 90.0% | 100.0% | 56.7% | 0.0% | 15.0% | 40 | 36 / 4 / 0 | 3/3 |
| Development — implemented production policy | 80.0% | 90.0% | 100.0% | 56.7% | 0.0% | 15.0% | 40 | 36 / 4 / 0 | 3/3 |
| Holdout — pre-change baseline | 100.0% | 90.0% | 100.0% | 100.0% | 10.0% | 40.0% | 40 | 20 / 20 / 0 | 3/3 |
| Holdout — strict entry-title retrieval | 90.0% | 50.0% | 50.0% | 50.0% | 0.0% | 0.0% | 12 | 10 / 2 / 0 | 3/3 |
| Holdout — broad evidence filter, no skip separation | 100.0% | 90.0% | 100.0% | 100.0% | 0.0% | 40.0% | 40 | 20 / 20 / 0 | 3/3 |
| Holdout — implemented production policy | 100.0% | 90.0% | 100.0% | 100.0% | 0.0% | 40.0% | 40 | 20 / 20 / 0 | 3/3 |

### Per-title primary coverage

Counts below are `returned / suitable` across both candidates.

| Split / policy | Software | ML | Python |
|---|---:|---:|---:|
| Development — pre-change baseline | 18 / 12 | 8 / 4 | 14 / 9 |
| Development — broad filter before title tie-break | 18 / 16 | 8 / 6 | 14 / 12 |
| Development — implemented production policy | 17 / 15 | 7 / 5 | 16 / 14 |
| Holdout — pre-change baseline | 18 / 8 | 6 / 4 | 16 / 8 |
| Holdout — broad filter before title tie-break | 16 / 8 | 10 / 4 | 14 / 8 |
| Holdout — implemented production policy | 15 / 8 | 10 / 4 | 15 / 8 |

The broad policy retains 100% of suitable listings in retrieval in both splits; strict entry-title filtering retrieves only 50%. In development, the implemented policy raises P@5 by 70 points, P@10 by 50 points, and suitable recall@20 by 15 points versus the pre-change snapshot, while reducing the primary seniority mismatch rate by 25 points. Holdout precision and recall stay the same as baseline, while mismatch drops from 10% to zero. Filtering removed explicit five-year conflicts only when the synthetic résumé stated a lower professional-years total.

Title fairness does not change P@5/P@10 here. It shifts a small number of records among near-equal scores without changing aggregate suitable recall on these final runs. It therefore adds representation without forcing a title ahead of a result more than three fit points higher, but it does not guarantee a relevance gain.

## Requirement and uncertainty behavior

- Explicit required/minimum years are compared only with an explicit, scoped professional-years statement found in the résumé. If candidate years are absent, the result goes to review-required; the system does not assume zero or infer years from dates.
- Preferred years are reported as preferred evidence and do not disqualify a candidate.
- Unclassified years language stays uncertain and requires review.
- Employer-specific numeric levels, including Engineer I/II/III and Level 4/5, are not mapped to universal seniority. They remain review-required unless separate description evidence provides a comparable requirement. The prior explicit junior/associate/graduate/intern markers and explicit Senior/Staff/Principal/role-contextual Lead markers remain in effect.
- Incomplete Adzuna excerpts cannot establish that omitted qualifications are absent. They remain review-required.

In the development split, uncertainty rises from 12.5% to 20.0% after numeric levels and newly surfaced requirement ambiguity are kept in review. This is intentional visibility, not a claim that more listings are suitable. Holdout uncertainty remains 40.0%. The fixture has one explicit provider-empty case; it is distinct from runs that retrieve listings but produce zero suitable primary matches. No candidate-policy run is empty in these splits.

## Production behavior and limits

The initial provider query plan is unchanged: three selected titles with nearby and remote still produce six requests, with the existing 20-row provider page ceiling. No Adzuna request, provider activation, budget, geographic filter, application, approval, or database schema behavior changed.

The response separates recommended, review-required, not-recommended, and explicit senior-title exclusions. `jobs` remains the combined primary list for compatibility, with `recommendedJobs` and `reviewRequiredJobs` also provided. Skip results do not enter primary recommendations. Persisted primary matches stay within the existing RPC batch cap of 20; if there is spare capacity, top not-recommended results can also be persisted. Existing saved status is preserved by the RPC and application rows are not touched.

The benchmark does not model live provider ranking, cross-provider duplicates, Adzuna snippets versus full descriptions, employer-specific semantics beyond the fixtures, or the precision of extracting a years requirement from arbitrary prose. Only explicit text is used; borderline phrasing is routed to review. Two candidates and fixed synthetic ordering cannot establish production relevance. Do not deploy based on these metrics alone; validate on a larger human-reviewed evaluation set before changing thresholds or using more aggressive exclusions.
