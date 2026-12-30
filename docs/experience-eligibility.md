# Experience eligibility assessment

`search-jobs/experience-eligibility.ts` is called by the shared `assessMandatoryEligibility` evaluator. It uses the authenticated candidate profile and one selected résumé at a time. Profile employment and project records must be confirmed; résumé snippets retain `Selected résumé` provenance. It does not change the schema or combine résumé versions.

## Evidence and outcomes

- Confirmed employee, self-employed, and contract records may support professional experience. Freelance/self-employed work is not excluded for lacking a salaried employer.
- Volunteer and internship records can support practical or research experience when their activity evidence fits. They are not silently reclassified as professional employment. A volunteer record can support evidence of actually building and operating a production system, without implying paid work.
- Confirmed independent projects can support practical and explicitly independent-project experience. Coursework, certificates, bootcamps, training, and a skills list do not by themselves establish work experience.
- Research requires activity evidence such as conducting, investigating, studying, experimenting, analyzing, or publishing. A science degree, generic technical work, or a research job title by itself is insufficient.
- Production requires both an explicit production/live-system context and a relevant activity. Deployment of a prototype alone is not proof of production experience.
- Domain and technical subjects must be present in relevant activity evidence. Total professional tenure is not assigned to every technology mentioned in a role.
- Month-only dates use conservative bounds and overlapping intervals are unioned. Partial/missing dates and incomplete histories remain Unknown. Dates from education or projects are not used as work duration.
- A confirmed total professional duration or a conservative union of confirmed employee, self-employed, and contract intervals may resolve a general numeric professional minimum. Education-history completeness never establishes employment-history completeness; a short recorded interval with an incomplete or unverified employment history remains Unknown. Confirmed incompatibility requires a confirmed total duration below the threshold or explicit contradictory evidence.
- Subject-specific duration uses the same conservative interval bounds and union. A confirmed employment interval is counted for a subject only when the role title and activity summary both support it; merely listing a technology does not attribute the full role duration to that technology. Missing years/months are not guessed, and overlapping records are unioned rather than added.
- “A degree or equivalent professional experience” without a threshold or subject remains Unknown. Explicit, supported practical/research/project alternatives are evaluated separately; an arbitrary experience threshold is never invented.
- Explicitly accepted generic degree-or-experience qualification clauses are assessed as OR pathways even when the listing says “accepted” rather than “required.” Preferred clauses remain nonmandatory. Non-numeric equivalent professional experience without a scoped criterion stays Unknown.

Mandatory, preferred, bonus, illustrative, negated, and ambiguous clauses are kept separate where their wording supports it. Contrastive clauses with their own modality markers are split; a clear preferred/not-required clause does not create a gate. Mixed AND/OR scope that cannot be parsed safely remains Unknown. Unparseable detected experience scope is not silently converted to `not_required`.

Confirmed incompatibility requires a directly confirmed numeric professional shortfall or explicit contradiction that rules out the relevant mandatory pathway. Missing history is not zero. Unknown remains Review with the existing eligibility penalty; preferred qualifications do not cause a mandatory exclusion. Agent preparation still requires Apply, and user-initiated drafting policy is unchanged.

`search-jobs`, `assess-fit`, application tailoring, `run-agent`, and automatic résumé comparison reuse `assessMandatoryEligibility`. Search assesses each résumé independently against the same candidate-level profile evidence. It does not blend details from two résumé versions. External providers are not sent résumé/profile evidence.

## Bounded processing

The provider-normalized listing description is bounded to 30,000 characters. The profile snapshot accepts at most 50 employment and 50 project records, with bounded field lengths; résumé extraction itself has separate request/document limits. The experience evaluator examines at most 50 distinct mandatory statements and returns one Unknown overflow marker if there are more. The shared assessment returns at most 30 checks, with an Unknown overflow marker instead of silently dropping unresolved conditions. Date interval union sorts at most the bounded employment records. Exceeding or failing to interpret a condition preserves Unknown rather than removing it.

On this Mac, a synthetic 30,000-character description and a maximum 50 employment + 50 project profile took 60.5 ms for the first assessment call and 17.4 ms median / 19.6 ms p95 across 100 warm calls. These are local synthetic measurements, not Edge cold-start guarantees. Existing multi-résumé selection remained at two comparisons per candidate and zero additional provider requests; the latest measured median overhead was about 14.0 ms (the earlier run measured 4.1 ms, so this small local benchmark has noticeable timing variance).

## Reproducible evaluations

Existing 146-case development/holdout benchmark:

```sh
deno run --allow-read scripts/evaluate-experience-eligibility.ts
```

Baseline commit: `c70b8a2e5e6ff914901adc6a7690570c6b3535d5`. On the same fixture baseline was 39/116 (33.62%) development and 9/30 (30.00%) holdout; current is 114/116 (98.28%) and 30/30 (100%). Two development cases remain Unknown conservatively: a research-engineer record without software-engineering activity, and a deployed project with no production-scale evidence. Fixture SHA-256: `e83370eebc4ca52a57ddd072740d10d74b6593c44eea42877d369686b6e0e014`.

Independent adversarial fixture and evaluator:

```sh
deno run --allow-read scripts/evaluate-experience-adversarial.ts --split=all --mismatches
```

The 79-case fixture (55 development, 24 holdout) was authored and labeled before the corrections in this review and retains its labels. SHA-256: `52a2f480e49eeb095a77d91b015cb2febaef7bcbf9035fd1444e4296fd3d0e1c`.

| Split | Step 338B baseline | Reviewed implementation | Confusion matrix (expected rows; predicted columns E / U / I / N) |
|---|---:|---:|---|
| Development | 43/55 (78.18%) | 50/55 (90.91%) | Baseline E: 16/3/0/5; U: 0/23/0/4; I: 0/0/1/0; N: 0/0/0/3. Current E: 20/4/0/0; U: 1/26/0/0; I: 0/0/1/0; N: 0/0/0/3. |
| Holdout | 18/24 (75.00%) | 23/24 (95.83%) | Baseline E: 7/2/0/3; U: 0/9/0/1; I: 0/0/1/0; N: 0/0/0/1. Current E: 11/1/0/0; U: 0/10/0/0; I: 0/0/1/0; N: 0/0/0/1. |

Combined reviewed accuracy is 73/79 (92.41%): false-eligible 1, false-incompatible 0, missed-mandatory 0, unnecessary Unknown 5. Eligibility dispositions are baseline Apply/Review/Skip 40/37/2 and current 36/41/2. Full SearchPolicy dispositions are current Apply/Review/Skip 0/43/36 because these synthetic cases intentionally pass empty skill sets to isolate eligibility; they are not the same metric as the eligibility disposition.

Six frozen cases remain mismatched. Two month-only professional intervals do not conservatively establish a full five years, so they remain Unknown. Two project cases are labeled eligible for hands-on ML although their confirmed project summaries contain no ML activity, so they remain Unknown. The “not only professional experience but also research experience” case has both clauses mandatory, and its synthetic profile contains confirmed professional work plus demonstrated research activity, so Eligible is supported despite the frozen Unknown label. The final numeric equivalent-professional case has only month-boundary dates; conservative bounds are just under five full years, so it remains Unknown. These disagreements remain included in the measured accuracy and evaluator output.

The pre-correction adversarial result was 61/79 (77.22%). The correction recognizes explicit generic degree-or-equivalent experience statements phrased as accepted pathways; five previously omitted alternatives are now assessed. No fixture labels changed.

Step 338B.3 duration regressions cover incomplete employment history despite complete education, confirmed short total tenure, month-only versus exact dates at a five-year boundary, month-only intervals safely exceeding that boundary, overlapping subject-specific roles, ongoing roles with insufficient start-date precision, unconfirmed evidence, title/activity subject provenance, independent degree-or-experience alternatives, and Unknown/Review behavior. These corrections did not change any frozen benchmark outcome: degree 29/29, supplemental degree 97/104, original experience 144/146, and adversarial experience 73/79.

The eligibility-ranking evaluator's original synthetic text also had an unsupported internal-tools requirement on a listing labeled suitable. Its text was corrected without changing the label to isolate the ranking comparison. Both configurations are available in review notes/results: the original text fails the intended eligible-over-unknown ordering assertion; the corrected text passes. The 25-point first-Unknown penalty yielded P@5 96.30%, P@10 77.55%, recall@20 100%, and one Unknown in top five. The original text configuration yielded P@5 92.59%, P@10 77.55%, recall@20 100%, and two Unknowns in top five at that penalty. Both retained zero confirmed-ineligible listings in primary results.

The original degree fixture remains SHA-256 `0b67a6ccf9164e88dd3190927f6bf2e26eac98a2ca70a5a95dd92605e9d83e39` and scores 29/29. The supplemental degree fixture remains SHA-256 `c92ac16ea396968b3510c7b36f0bf21524c4fe621e81d10c02e6580eb4fce795`; two of its cases label explicit experience requirements `not_required` because the fixture was degree-focused. The full eligibility evaluator correctly returns Unknown for “Business Analyst (BA) experience is required” and “Experience using LLM applications is required; no degree is required” when candidate evidence is absent. Five other supplemental degree mismatches predate this experience integration and remain visible.

All benchmarks are synthetic and do not predict live-market accuracy. Frozen labels are reported as written, including cases whose rationale conflicts with their own synthetic evidence.
